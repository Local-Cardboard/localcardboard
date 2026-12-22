//! Shop distances matching PostGIS `geography` via Karney's geodesic on the WGS84
//! ellipsoid, with PostGIS's flattening (from its two axes) and points stored in radians
//! so miles match Postgres to the last digit.
//!
//! Why this file carries a second Karney solver: for 16 listed shops, calling
//! `geographiclib_rs::Geodesic::inverse` per shop costs ~62k user instructions (~25% of
//! a 244k broad search). Precomputing each shop's reduced latitude once at snapshot load
//! and running Karney's short-line inverse 4 shops at a time (in exact operation order,
//! using scalar `libm` calls and no FMA contraction) cuts that to ~22k with bit-for-bit
//! identical `f64` outputs; any pair outside the 2-iteration short-line domain falls back
//! to `WGS84.inverse`.

use std::f64::consts::PI;
use std::ops::{Add, Div, Mul, Neg, Sub};
use std::sync::LazyLock;

use geographiclib_rs::{Geodesic, InverseGeodesic};

pub const METRES_PER_MILE: f64 = 1609.344;

const A: f64 = 6_378_137.0;
const B_POSTGIS: f64 = A * (1.0 - 1.0 / 298.257_223_563);
const F: f64 = (A - B_POSTGIS) / A;

static WGS84: LazyLock<Geodesic> = LazyLock::new(|| Geodesic::new(A, F));

/// Private series coefficients mirroring `geographiclib-rs 0.2.7`'s `Geodesic::new(A, F)`.
struct KarneyConsts {
    a3x: [f64; 6],
    c3x: [f64; 15],
    etol2: f64,
}

static KARNEY: LazyLock<KarneyConsts> = LazyLock::new(|| {
    const COEFF_A3: [f64; 18] = [
        -3.0, 128.0, -2.0, -3.0, 64.0, -1.0, -3.0, -1.0, 16.0, 3.0, -1.0, -2.0, 8.0, 1.0, -1.0,
        2.0, 1.0, 1.0,
    ];
    const COEFF_C3: [f64; 45] = [
        3.0, 128.0, 2.0, 5.0, 128.0, -1.0, 3.0, 3.0, 64.0, -1.0, 0.0, 1.0, 8.0, -1.0, 1.0, 4.0,
        5.0, 256.0, 1.0, 3.0, 128.0, -3.0, -2.0, 3.0, 64.0, 1.0, -3.0, 2.0, 32.0, 7.0, 512.0,
        -10.0, 9.0, 384.0, 5.0, -9.0, 5.0, 192.0, 7.0, 512.0, -14.0, 7.0, 512.0, 21.0, 2560.0,
    ];
    let n = F / (2.0 - F);
    let polyval = |m: usize, p: &[f64]| p[1..=m].iter().fold(p[0], |y, &v| y * n + v);
    let (mut a3x, mut o) = ([0.0; 6], 0);
    for (k, j) in (0..6usize).rev().enumerate() {
        let m = j.min(5 - j);
        a3x[k] = polyval(m, &COEFF_A3[o..]) / COEFF_A3[o + m + 1];
        o += m + 2;
    }
    let (mut c3x, mut o, mut k) = ([0.0; 15], 0, 0);
    for l in 1..6usize {
        for j in (l..6usize).rev() {
            let m = j.min(5 - j);
            c3x[k] = polyval(m, &COEFF_C3[o..]) / COEFF_C3[o + m + 1];
            k += 1;
            o += m + 2;
        }
    }
    let tol2 = f64::EPSILON.sqrt();
    let etol2 = 0.1 * tol2 / (F.abs().max(0.001) * (1.0 - F / 2.0).min(1.0) / 2.0).sqrt();
    KarneyConsts { a3x, c3x, etol2 }
});

#[derive(Clone, Copy, Debug)]
pub struct Place {
    pub lat: f64,
    pub lng: f64,
}

#[inline]
fn through_radians(x: f64) -> f64 {
    (PI * x / 180.0) * 180.0 / PI
}

pub fn metres(place: Place, shop: Place) -> f64 {
    WGS84.inverse(
        through_radians(shop.lat),
        through_radians(shop.lng),
        through_radians(place.lat),
        through_radians(place.lng),
    )
}

pub fn miles_of(metres: f64) -> f64 {
    (metres * 1e8).round() / 1e8 / METRES_PER_MILE
}

/// Precomputed reduced latitude and 3D ECEF position for one point on WGS84.
#[derive(Clone, Copy)]
struct PrePoint {
    place: Place,
    lat_r: f64,
    lon_n: f64,
    sbet_abs: f64,
    cbet: f64,
    dn: f64,
    ecef: [f64; 3],
}

/// Per-shop geodesic halves, built once when a snapshot opens.
pub struct PreparedShops {
    points: Vec<PrePoint>,
}

impl PreparedShops {
    pub fn new(lat: &[f64], lng: &[f64]) -> PreparedShops {
        PreparedShops {
            points: lat
                .iter()
                .zip(lng)
                .map(|(&lat, &lng)| PrePoint::new(Place { lat, lng }))
                .collect(),
        }
    }
}

/// Mirrors `geographiclib_rs::geomath::{sum, ang_round, ang_normalize, sincosd}` (`geomath.rs:20..137`).
#[inline]
fn two_sum(u: f64, v: f64) -> (f64, f64) {
    let s = u + v;
    let up = s - v;
    (s, -((up - u) + ((s - up) - v)))
}

#[inline]
fn ang_round(x: f64) -> f64 {
    let z = 1.0 / 16.0;
    let mut y = x.abs();
    if y < z {
        y = z - (z - y);
    }
    if x == 0.0 {
        0.0
    } else if x < 0.0 {
        -y
    } else {
        y
    }
}

#[inline]
fn ang_normalize(x: f64) -> f64 {
    let z = if !x.is_finite() {
        f64::NAN
    } else if x == 0.0 {
        x
    } else {
        x % 360.0
    };
    let y = if z < -180.0 {
        z + 360.0
    } else if z < 180.0 {
        z
    } else {
        z - 360.0
    };
    if y == -180.0 { 180.0 } else { y }
}

#[inline]
fn sincosd_lat(lat: f64) -> (f64, f64) {
    let (r_deg, q) = if lat.abs() <= 45.0 {
        (lat, 0u32)
    } else if lat > 45.0 {
        (lat - 90.0, 1)
    } else {
        (lat + 90.0, 3)
    };
    let (s, c) = r_deg.to_radians().sin_cos();
    let (mut sinx, mut cosx) = match q {
        0 => (s, c),
        1 => (c, -s),
        _ => (-c, s),
    };
    cosx += 0.0;
    if sinx == 0.0 {
        sinx = sinx.copysign(lat);
    }
    (sinx, cosx)
}

impl PrePoint {
    fn new(place: Place) -> PrePoint {
        let g = &*WGS84;
        let lat_t = through_radians(place.lat);
        let lat_r = if lat_t.abs() > 90.0 {
            f64::NAN
        } else {
            ang_round(lat_t)
        };
        let lon_n = ang_normalize(through_radians(place.lng));
        let (mut sbet, mut cbet) = sincosd_lat(-lat_r.abs());
        sbet *= g._f1;
        let r = sbet.hypot(cbet);
        sbet /= r;
        cbet = (cbet / r).max(g.tiny_);
        let dn = (1.0 + g._ep2 * sbet * sbet).sqrt();
        let (slon, clon) = lon_n.to_radians().sin_cos();
        let ecef = [
            A * cbet * clon,
            A * cbet * slon,
            g._b * if lat_r < 0.0 { sbet } else { -sbet },
        ];
        PrePoint {
            place,
            lat_r,
            lon_n,
            sbet_abs: -sbet,
            cbet,
            dn,
            ecef,
        }
    }

    /// A straight chord through the ellipsoid is never longer than the surface geodesic.
    #[inline]
    fn outside_by_chord(&self, other: &PrePoint, max_metres: f64) -> bool {
        if !(max_metres >= 0.0 && max_metres.is_finite()) {
            return false;
        }
        let [dx, dy, dz] = [0, 1, 2].map(|k| self.ecef[k] - other.ecef[k]);
        let limit = max_metres + 1.0;
        dx * dx + dy * dy + dz * dz > limit * limit
    }
}

/// Four-lane `f64` value; compiles to AVX2 vector instructions inside `karney_x4_avx2`
/// and identical SSE2 arithmetic on other x86_64 CPUs.
#[derive(Clone, Copy)]
struct Four([f64; 4]);

impl Four {
    #[inline(always)]
    fn splat(x: f64) -> Four {
        Four([x; 4])
    }
    #[inline(always)]
    fn sqrt(self) -> Four {
        Four(self.0.map(f64::sqrt))
    }
    #[inline(always)]
    fn max0(self) -> Four {
        Four(self.0.map(|x| if x > 0.0 { x } else { 0.0 }))
    }
    #[inline(always)]
    fn map2(self, b: Four, f: impl Fn(f64, f64) -> f64) -> Four {
        let (a, b) = (self.0, b.0);
        Four([f(a[0], b[0]), f(a[1], b[1]), f(a[2], b[2]), f(a[3], b[3])])
    }
}

macro_rules! impl_four_op {
    ($tr:ident, $fn:ident, $op:tt) => {
        impl $tr for Four {
            type Output = Four;
            #[inline(always)]
            fn $fn(self, rhs: Four) -> Four {
                let (a, b) = (self.0, rhs.0);
                Four([a[0] $op b[0], a[1] $op b[1], a[2] $op b[2], a[3] $op b[3]])
            }
        }
        impl $tr<f64> for Four {
            type Output = Four;
            #[inline(always)]
            fn $fn(self, rhs: f64) -> Four { self $op Four::splat(rhs) }
        }
        impl $tr<Four> for f64 {
            type Output = Four;
            #[inline(always)]
            fn $fn(self, rhs: Four) -> Four { Four::splat(self) $op rhs }
        }
    };
}
impl_four_op!(Add, add, +);
impl_four_op!(Sub, sub, -);
impl_four_op!(Mul, mul, *);
impl_four_op!(Div, div, /);

impl Neg for Four {
    type Output = Four;
    #[inline(always)]
    fn neg(self) -> Four {
        Four(self.0.map(|x| -x))
    }
}

/// Mirrors `geomath::polyval` (`geomath.rs:30..36`).
#[inline(always)]
fn poly<const M: usize>(p: [f64; M], x: Four) -> Four {
    p[1..].iter().fold(Four::splat(p[0]), |y, &v| y * x + v)
}

/// Mirrors `geomath::sin_cos_series(true, sinx, cosx, c)` (`geomath.rs:180..203`).
#[inline(always)]
fn series_sin<const N: usize>(sinx: Four, cosx: Four, c: &[Four; N]) -> Four {
    let ar = 2.0 * (cosx - sinx) * (cosx + sinx);
    let odd = (N - 1) & 1;
    let (mut y0, mut y1) = (
        if odd != 0 { c[N - 1] } else { Four::splat(0.0) },
        Four::splat(0.0),
    );
    let mut k = N - odd;
    while k > 1 {
        k -= 1;
        y1 = ar * y0 - y1 + c[k];
        k -= 1;
        y0 = ar * y1 - y0 + c[k];
    }
    2.0 * sinx * cosx * y0
}

/// Mirrors `geomath::{_A1m1f, _A2m1f, _C1f, _C2f}` (`geomath.rs:246..306`) and `Geodesic::_C3f` (`geodesic.rs:180..191`).
#[inline(always)]
fn a1m1f(eps: Four) -> Four {
    let e2 = eps * eps;
    (poly([1.0, 4.0, 64.0], e2) * e2 / 256.0 + eps) / (1.0 - eps)
}

#[inline(always)]
fn a2m1f(eps: Four) -> Four {
    let e2 = eps * eps;
    (poly([-11.0, -28.0, -192.0], e2) * e2 / 256.0 - eps) / (1.0 + eps)
}

#[inline(always)]
fn c1f(eps: Four) -> [Four; 7] {
    let e2 = eps * eps;
    let d3 = e2 * eps;
    let d4 = d3 * eps;
    let d5 = d4 * eps;
    let d6 = d5 * eps;
    [
        Four::splat(0.0),
        eps * poly([-1.0, 6.0, -16.0], e2) / 32.0,
        e2 * poly([-9.0, 64.0, -128.0], e2) / 2048.0,
        d3 * poly([9.0, -16.0], e2) / 768.0,
        d4 * poly([3.0, -5.0], e2) / 512.0,
        d5 * -7.0 / 1280.0,
        d6 * -7.0 / 2048.0,
    ]
}

#[inline(always)]
fn c2f(eps: Four) -> [Four; 7] {
    let e2 = eps * eps;
    let d3 = e2 * eps;
    let d4 = d3 * eps;
    let d5 = d4 * eps;
    let d6 = d5 * eps;
    [
        Four::splat(0.0),
        eps * poly([1.0, 2.0, 16.0], e2) / 32.0,
        e2 * poly([35.0, 64.0, 384.0], e2) / 2048.0,
        d3 * poly([15.0, 80.0], e2) / 768.0,
        d4 * poly([7.0, 35.0], e2) / 512.0,
        d5 * 63.0 / 1280.0,
        d6 * 77.0 / 2048.0,
    ]
}

#[inline(always)]
fn c3f(eps: Four, x: &[f64; 15]) -> [Four; 6] {
    let m2 = eps * eps;
    let m3 = m2 * eps;
    let m4 = m3 * eps;
    let m5 = m4 * eps;
    [
        Four::splat(0.0),
        eps * poly([x[0], x[1], x[2], x[3], x[4]], eps),
        m2 * poly([x[5], x[6], x[7], x[8]], eps),
        m3 * poly([x[9], x[10], x[11]], eps),
        m4 * poly([x[12], x[13]], eps),
        m5 * x[14],
    ]
}

#[inline(always)]
fn non_pos(x: f64) -> bool {
    x <= 0.0 || x.is_nan()
}

/// Exact-operation-order 4-lane port of `geographiclib_rs::Geodesic::_gen_inverse`
/// (`geodesic.rs:556..608` setup, `285..313` `_InverseStart` shortline,
/// `426..517` + `730..792` two Newton iterations of `_Lambda12`, and `240..275` `_Lengths`).
/// Returns `(metres, needs_library)`.
#[inline(always)]
fn karney_x4(shops: &[PrePoint; 4], origin: &PrePoint) -> ([f64; 4], [bool; 4]) {
    let (g, kc, tol0) = (&*WGS84, &*KARNEY, f64::EPSILON);
    if !origin.lat_r.is_finite() || !origin.lon_n.is_finite() {
        return ([0.0; 4], [true; 4]);
    }

    let (mut sb1_a, mut cb1_a, mut d1_a) = ([-0.5; 4], [0.866; 4], [1.0; 4]);
    let (mut sb2_a, mut cb2_a, mut d2_a) = ([-0.51; 4], [0.86; 4], [1.0; 4]);
    let (mut sl_a, mut cl_a) = ([0.01; 4], [0.99995; 4]);
    let (mut sa1_a, mut ca1_a, mut c2t_a) = ([0.7; 4], [0.7; 4], [0.01; 4]);
    let mut fallback = [false; 4];

    // Setup (`geodesic.rs:556..608`) + `_InverseStart` shortline (`geodesic.rs:285..313`).
    for i in 0..4 {
        let (p1, p2) = (&shops[i], origin);
        let (mut lat1, mut lat2) = (p1.lat_r, p2.lat_r);
        if !lat1.is_finite() || !p1.lon_n.is_finite() {
            fallback[i] = true;
            continue;
        }
        let neg_lon1 = if p1.lon_n == 180.0 { 180.0 } else { -p1.lon_n };
        let (d, t) = two_sum(neg_lon1, p2.lon_n);
        let d = ang_normalize(d);
        let (lon12_raw, _) = if d == 180.0 && t > 0.0 {
            two_sum(-180.0, t)
        } else {
            two_sum(d, t)
        };
        let lon12 = if lon12_raw >= 0.0 { 1.0 } else { -1.0 } * ang_round(lon12_raw);
        if lon12 == 0.0 || lon12 > 45.0 {
            fallback[i] = true;
            continue;
        }
        let lam12 = lon12.to_radians();
        let (a, b) = if lat1.abs() < lat2.abs() {
            std::mem::swap(&mut lat1, &mut lat2);
            (p2, p1)
        } else {
            (p1, p2)
        };
        if lat1 == 0.0 || lat2 == 0.0 || lat1.abs() >= 89.9 {
            fallback[i] = true;
            continue;
        }
        let (sb1, cb1, d1) = (-a.sbet_abs, a.cbet, a.dn);
        let mut sb2 = if (lat1 < 0.0) == (lat2 < 0.0) {
            -b.sbet_abs
        } else {
            b.sbet_abs
        };
        let (mut cb2, d2) = (b.cbet, b.dn);
        if cb1 < -sb1 {
            if cb2 == cb1 {
                sb2 = if sb2 < 0.0 { sb1 } else { -sb1 };
            }
        } else if sb2.abs() == -sb1 {
            cb2 = cb1;
        }
        if cb2 == cb1 || sb2.abs() == -sb1 {
            fallback[i] = true;
            continue;
        }
        let (sbet12, cbet12) = (sb2 * cb1 - cb2 * sb1, cb2 * cb1 + sb2 * sb1);
        if !(cbet12 >= 0.0 && sbet12 < 0.5 && cb2 * lam12 < 0.5) {
            fallback[i] = true;
            continue;
        }
        let (sl, cl) = lam12.sin_cos();
        let mut sbetm2 = (sb1 + sb2) * (sb1 + sb2);
        sbetm2 /= sbetm2 + (cb1 + cb2) * (cb1 + cb2);
        let dnm = (1.0 + g._ep2 * sbetm2).sqrt();
        let (so, co) = (lam12 / (g._f1 * dnm)).sin_cos();
        let salp1 = cb2 * so;
        let calp1 = if co >= 0.0 {
            sbet12 + cb2 * sb1 * (so * so) / (1.0 + co)
        } else {
            (sb2 * cb1 + cb2 * sb1) - cb2 * sb1 * (so * so) / (1.0 - co)
        };
        let ssig12 = salp1.hypot(calp1);
        if !(ssig12 >= kc.etol2 && salp1 > 0.0) {
            fallback[i] = true;
            continue;
        }
        (sb1_a[i], cb1_a[i], d1_a[i]) = (sb1, cb1, d1);
        (sb2_a[i], cb2_a[i], d2_a[i]) = (sb2, cb2, d2);
        (sl_a[i], cl_a[i], sa1_a[i], ca1_a[i]) = (sl, cl, salp1 / ssig12, calp1 / ssig12);
        c2t_a[i] = if cb1 < -sb1 {
            (cb2 - cb1) * (cb1 + cb2)
        } else {
            (sb1 - sb2) * (sb1 + sb2)
        };
    }
    if fallback.iter().all(|&f| f) {
        return ([0.0; 4], fallback);
    }

    let (sbet1, cbet1, dn1) = (Four(sb1_a), Four(cb1_a), Four(d1_a));
    let (sbet2, cbet2, dn2) = (Four(sb2_a), Four(cb2_a), Four(d2_a));
    let (slam12, clam12, calp2_term) = (Four(sl_a), Four(cl_a), Four(c2t_a));
    let (mut salp1, mut calp1) = (Four(sa1_a), Four(ca1_a));
    let (mut done, mut tripn, mut saved_s12) = ([false; 4], [false; 4], [0.0; 4]);

    // Two Newton iterations of `_Lambda12` (`geodesic.rs:426..517, 730..792`).
    for iter in 0..2 {
        let salp0 = salp1 * cbet1;
        let calp0 = calp1.map2(salp1 * sbet1, f64::hypot);

        let c1 = calp1 * cbet1;
        let r1 = sbet1.map2(c1, f64::hypot);
        let (ssig1, csig1) = (sbet1 / r1, c1 / r1);

        let v2 = c1 * c1 + calp2_term;
        for (fb, x) in fallback.iter_mut().zip(v2.0) {
            *fb |= non_pos(x);
        }
        let calp2 = v2.max0().sqrt() / cbet2;
        let c2 = calp2 * cbet2;
        let r2 = sbet2.map2(c2, f64::hypot);
        let (ssig2, csig2) = (sbet2 / r2, c2 / r2);

        let sig12 = (csig1 * ssig2 - ssig1 * csig2)
            .max0()
            .map2(csig1 * csig2 + ssig1 * ssig2, f64::atan2);

        let (somg1, somg2) = (salp0 * sbet1, salp0 * sbet2);
        let somg12 = (c1 * somg2 - somg1 * c2).max0();
        let comg12 = c1 * c2 + somg1 * somg2;
        let eta =
            (somg12 * clam12 - comg12 * slam12).map2(comg12 * clam12 + somg12 * slam12, f64::atan2);

        let k2 = (calp0 * calp0) * g._ep2;
        let eps = k2 / (2.0 * (1.0 + (1.0 + k2).sqrt()) + k2);
        let c3 = c3f(eps, &kc.c3x);
        let b312 = series_sin(ssig2, csig2, &c3) - series_sin(ssig1, csig1, &c3);
        let domg12 = ((-F * poly(kc.a3x, eps)) * salp0) * (sig12 + b312);
        let v = eta + domg12;

        if iter == 1 {
            // Final `_Lengths(DISTANCE)` (`geodesic.rs:248..252, 804`).
            let (a1, c1a) = (a1m1f(eps) + 1.0, c1f(eps));
            let b1 = series_sin(ssig2, csig2, &c1a) - series_sin(ssig1, csig1, &c1a);
            let mut out = (a1 * (sig12 + b1) * g._b).0;
            for i in 0..4 {
                if done[i] {
                    out[i] = saved_s12[i];
                } else {
                    let thresh = if tripn[i] { 8.0 * tol0 } else { tol0 };
                    if v.0[i].abs() >= thresh || v.0[i].is_nan() {
                        fallback[i] = true;
                    }
                }
            }
            return (out, fallback);
        }

        for i in 0..4 {
            let av = v.0[i].abs();
            done[i] = av < tol0;
            tripn[i] = av <= 16.0 * tol0;
        }
        let (a1_m1, c1a) = (a1m1f(eps), c1f(eps));
        let (a2_m1, c2a) = (a2m1f(eps), c2f(eps));
        let (m0x, a1, a2) = (a1_m1 - a2_m1, a1_m1 + 1.0, a2_m1 + 1.0);

        if done.iter().any(|&d| d) {
            let b1 = series_sin(ssig2, csig2, &c1a) - series_sin(ssig1, csig1, &c1a);
            saved_s12 = (a1 * (sig12 + b1) * g._b).0;
            if done.iter().all(|&d| d) {
                return (saved_s12, fallback);
            }
        }

        // `_Lengths(REDUCEDLENGTH)` derivative and Newton update (`geodesic.rs:486..516, 767..783`).
        let mut cdiff = [Four::splat(0.0); 7];
        for l in 1..=6 {
            cdiff[l] = a1 * c1a[l] - a2 * c2a[l];
        }
        let j12 =
            m0x * sig12 + (series_sin(ssig2, csig2, &cdiff) - series_sin(ssig1, csig1, &cdiff));
        let m12b = dn2 * (csig1 * ssig2) - dn1 * (ssig1 * csig2) - csig1 * csig2 * j12;
        let dv = m12b * (g._f1 / c2);
        let dalp1 = -v / dv;
        let (mut sd_a, mut cd_a) = ([0.0; 4], [1.0; 4]);
        for i in 0..4 {
            if non_pos(dv.0[i]) || dalp1.0[i].abs() >= PI || dalp1.0[i].is_nan() {
                fallback[i] = true;
            } else {
                (sd_a[i], cd_a[i]) = dalp1.0[i].sin_cos();
            }
        }
        let (sd, cd) = (Four(sd_a), Four(cd_a));
        let (nsa, nca) = (salp1 * cd + calp1 * sd, calp1 * cd - salp1 * sd);
        for (fb, x) in fallback.iter_mut().zip(nsa.0) {
            *fb |= non_pos(x);
        }
        let rn = nsa.map2(nca, f64::hypot);
        (salp1, calp1) = (nsa / rn, nca / rn);
    }
    unreachable!()
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2")]
unsafe fn karney_x4_avx2(shops: &[PrePoint; 4], origin: &PrePoint) -> ([f64; 4], [bool; 4]) {
    karney_x4(shops, origin)
}

fn solve_batch(shops: &[PrePoint; 4], origin: &PrePoint) -> ([f64; 4], [bool; 4]) {
    #[cfg(target_arch = "x86_64")]
    {
        static AVX2: LazyLock<bool> = LazyLock::new(|| is_x86_feature_detected!("avx2"));
        if *AVX2 {
            // SAFETY: `AVX2` checked `is_x86_feature_detected!("avx2")` above.
            return unsafe { karney_x4_avx2(shops, origin) };
        }
    }
    karney_x4(shops, origin)
}

/// Fills `inside` and `miles` for every listed shop whose geodesic distance to `place`
/// is `<= max_metres`, matching `metres(place, shop)` bit-for-bit.
pub fn distances_within(
    place: Place,
    shops: &PreparedShops,
    listed: &[u8],
    max_metres: f64,
    inside: &mut [bool],
    miles: &mut [f64],
) {
    let origin = PrePoint::new(place);
    let mut batch_idx = [0usize; 4];
    let mut len = 0usize;
    let mut flush = |batch_idx: &[usize; 4], take: usize| {
        let batch = batch_idx.map(|k| shops.points[k]);
        let (mut dists, fb) = solve_batch(&batch, &origin);
        for lane in 0..take {
            let k = batch_idx[lane];
            if fb[lane] {
                dists[lane] = metres(place, shops.points[k].place);
            }
            if dists[lane] <= max_metres {
                inside[k] = true;
                miles[k] = miles_of(dists[lane]);
            }
        }
    };
    for (k, (&is_listed, shop)) in listed.iter().zip(&shops.points).enumerate() {
        if is_listed == 0 || origin.outside_by_chord(shop, max_metres) {
            continue;
        }
        batch_idx[len] = k;
        len += 1;
        if len == 4 {
            flush(&batch_idx, 4);
            len = 0;
        }
    }
    if len > 0 {
        let first = batch_idx[0];
        batch_idx[len..].fill(first);
        flush(&batch_idx, len);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Rounded to 1e-8 metres as PostGIS's ST_Distance rounds.
    fn rounded(place: Place, shop: Place) -> f64 {
        (metres(place, shop) * 1e8).round() / 1e8
    }

    #[test]
    fn measures_as_postgis_does() {
        let origin = Place {
            lat: 36.154,
            lng: -95.9928,
        };
        assert_eq!(metres(origin, origin), 0.0);
        // Each against ST_Distance on geography (PostGIS 3.6, PROJ 9.7).
        let okc = Place {
            lat: 35.4676,
            lng: -97.5164,
        };
        assert_eq!(rounded(origin, okc), 157_355.850_293_82);
        assert_eq!(
            rounded(
                Place { lat: 0.0, lng: 0.0 },
                Place {
                    lat: 0.5,
                    lng: 179.7
                }
            ),
            19_944_127.420_750_46
        );
        // A shop where plain WGS84 in degrees lands one rounding step off (…9322).
        let shop = Place {
            lat: 36.264_515,
            lng: -95.854_46,
        };
        assert_eq!(rounded(origin, shop), 17_468.295_932_21);
        assert_eq!(
            miles_of(metres(origin, shop)),
            17_468.295_932_21 / METRES_PER_MILE
        );
    }

    #[test]
    fn batch_distances_match_geographiclib_bit_for_bit() {
        let mut seed = 0x1234_5678_9ABC_DEF1u64;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            (seed >> 11) as f64 * (1.0 / (1u64 << 53) as f64)
        };
        let mut range = |lo: f64, hi: f64| lo + (hi - lo) * next();

        // Real Tulsa-area shops plus edge cases: poles, equator, date line, antipode,
        // coincident, and out-of-range / non-finite coordinates.
        let coords: Vec<(f64, f64)> = vec![
            (36.2793, -95.8323),
            (35.9605, -95.9766),
            (36.1062, -95.9136),
            (36.1051, -95.9140),
            (36.0616, -95.8249),
            (36.1477, -95.9249),
            (36.1039, -95.8786),
            (36.0643, -95.9584),
            (36.264_515, -95.854_46),
            (0.0, 0.0),
            (89.999, 12.0),
            (-89.999, -170.0),
            (45.0, 179.99),
            (-45.0, -179.99),
            (45.0, 180.0),
            (45.0, -180.0),
            (-36.154, 84.0072),
            (95.0, 0.0),
            (f64::NAN, -95.9),
            (36.154, -95.9928),
        ];
        let lats: Vec<f64> = coords.iter().map(|c| c.0).collect();
        let lngs: Vec<f64> = coords.iter().map(|c| c.1).collect();
        let listed = vec![1u8; coords.len()];
        let prepared = PreparedShops::new(&lats, &lngs);

        let mut origins = vec![
            Place {
                lat: 36.154,
                lng: -95.9928,
            },
            Place { lat: 0.0, lng: 0.0 },
            Place {
                lat: 90.0,
                lng: 0.0,
            },
            Place {
                lat: -90.0,
                lng: 180.0,
            },
            Place {
                lat: 45.0,
                lng: -179.995,
            },
            Place {
                lat: 95.0,
                lng: 0.0,
            },
            Place {
                lat: f64::NAN,
                lng: 0.0,
            },
            Place {
                lat: 36.154,
                lng: f64::INFINITY,
            },
        ];
        for _ in 0..10_000 {
            origins.push(Place {
                lat: 36.154 + range(-0.4, 0.4),
                lng: -95.9928 + range(-0.4, 0.4),
            });
        }
        for _ in 0..2_000 {
            origins.push(Place {
                lat: range(-89.99, 89.99),
                lng: range(-180.0, 180.0),
            });
        }

        let mut inside = vec![false; coords.len()];
        let mut miles = vec![f64::NAN; coords.len()];
        for (idx, &origin) in origins.iter().enumerate() {
            let max_m = match idx % 4 {
                0 => 10.0,
                1 => 30.0,
                2 => 15_000.0,
                _ => 0.0,
            } * METRES_PER_MILE;
            inside.fill(false);
            miles.fill(f64::NAN);
            distances_within(origin, &prepared, &listed, max_m, &mut inside, &mut miles);

            for (k, &(lat, lng)) in coords.iter().enumerate() {
                let exact = metres(origin, Place { lat, lng });
                let want_in = exact <= max_m;
                assert_eq!(inside[k], want_in);
                if want_in {
                    assert_eq!(miles[k].to_bits(), miles_of(exact).to_bits());
                } else {
                    assert!(miles[k].is_nan());
                }
            }
        }

        // Direct 64-bit check on both plain and AVX2 paths.
        let (mut fast_hits, mut fallback_hits) = (0usize, 0usize);
        for i in 0..50_000 {
            let (olat, olon) = if i < 35_000 {
                (36.154 + range(-0.5, 0.5), -95.9928 + range(-0.5, 0.5))
            } else if i < 45_000 {
                (36.154 + range(-3.0, 3.0), -95.9928 + range(-3.0, 3.0))
            } else {
                (range(-89.5, 89.5), range(-180.0, 180.0))
            };
            let o = PrePoint::new(Place {
                lat: olat,
                lng: olon,
            });
            let batch = [
                prepared.points[i % 9],
                prepared.points[(i + 1) % 9],
                prepared.points[(i + 2) % 9],
                prepared.points[9 + (i % (prepared.points.len() - 9))],
            ];
            let (res_plain, fb_plain) = karney_x4(&batch, &o);
            let (res, fb) = solve_batch(&batch, &o);
            assert_eq!(fb, fb_plain);
            for lane in 0..4 {
                if fb[lane] {
                    fallback_hits += 1;
                } else {
                    fast_hits += 1;
                    let ex = metres(o.place, batch[lane].place);
                    assert_eq!(res[lane].to_bits(), ex.to_bits());
                    assert_eq!(res_plain[lane].to_bits(), ex.to_bits());
                }
            }
        }
        assert!(fast_hits > 100_000, "got {fast_hits} fast hits");
        assert!(fallback_hits > 10_000, "got {fallback_hits} fallback hits");
    }
}
