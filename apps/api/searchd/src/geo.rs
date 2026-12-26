//! Shop distances matching PostGIS `geography` via Karney's geodesic on the WGS84
//! ellipsoid, with PostGIS's flattening (from its two axes) and points stored in radians
//! so miles match Postgres to the last digit.

use std::f64::consts::PI;
use std::sync::LazyLock;

use geographiclib_rs::{Geodesic, InverseGeodesic};

pub const METRES_PER_MILE: f64 = 1609.344;

static WGS84: LazyLock<Geodesic> = LazyLock::new(|| {
    let a = 6_378_137.0;
    let b = a * (1.0 - 1.0 / 298.257_223_563);
    Geodesic::new(a, (a - b) / a)
});

#[derive(Clone, Copy, Debug)]
pub struct Place {
    pub lat: f64,
    pub lng: f64,
}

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

/// Conservative WGS84 bounding box around a place for a maximum distance in metres.
/// Any shop outside these bounds is guaranteed to be strictly farther than `most` metres.
pub struct Bounds {
    place: Place,
    max_dlat: f64,
    max_dlng: f64,
    active: bool,
}

impl Bounds {
    pub fn new(place: Place, most: f64) -> Bounds {
        if !place.lat.is_finite()
            || !place.lng.is_finite()
            || place.lat.abs() > 90.0
            || place.lng.abs() > 180.0
            || !most.is_finite()
            || most < 0.0
        {
            return Bounds {
                place,
                max_dlat: 0.0,
                max_dlng: 0.0,
                active: false,
            };
        }
        // Minimum meridional arc length on WGS84 is > 110,574 m/deg; 110,000 + 1 m margin is strict.
        let padded = most + 1.0;
        let max_dlat = padded / 110_000.0;
        let lat_bound = place.lat.abs() + max_dlat;
        // Geodesic >= 3D chord >= horizontal chord >= 2 * a * cos(lat_bound) * sin(dlng / 2),
        // using 6,378,000 m (< WGS84 semi-major axis a = 6,378,137 m) for margin.
        let max_dlng = if lat_bound < 90.0 {
            let cos_bound = lat_bound.to_radians().cos();
            let sin_half = padded / (2.0 * 6_378_000.0 * cos_bound);
            if sin_half < 1.0 {
                2.0 * sin_half.asin().to_degrees()
            } else {
                360.0
            }
        } else {
            360.0
        };
        Bounds {
            place,
            max_dlat,
            max_dlng,
            active: true,
        }
    }

    #[inline]
    pub fn might_contain(&self, shop: Place) -> bool {
        if !self.active || shop.lat.abs() > 90.0 || shop.lng.abs() > 180.0 {
            return true;
        }
        if (shop.lat - self.place.lat).abs() > self.max_dlat {
            return false;
        }
        if self.max_dlng < 180.0 {
            let mut dlng = (shop.lng - self.place.lng).abs();
            if dlng > 180.0 {
                dlng = 360.0 - dlng;
            }
            if dlng > self.max_dlng {
                return false;
            }
        }
        true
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
    fn bounds_never_reject_a_shop_within_radius() {
        let places = [
            Place { lat: 0.0, lng: 0.0 },
            Place {
                lat: 36.154,
                lng: -95.9928,
            },
            Place {
                lat: 89.99,
                lng: 0.0,
            },
            Place {
                lat: -89.99,
                lng: 180.0,
            },
            Place {
                lat: 90.0,
                lng: 45.0,
            },
            Place {
                lat: -90.0,
                lng: -180.0,
            },
            Place {
                lat: 0.0,
                lng: 179.999,
            },
            Place {
                lat: 0.0,
                lng: -179.999,
            },
            Place {
                lat: 60.0,
                lng: 179.5,
            },
            Place {
                lat: -60.0,
                lng: -179.5,
            },
        ];
        let shops = [
            Place { lat: 0.0, lng: 0.0 },
            Place {
                lat: 36.154,
                lng: -95.9928,
            },
            Place {
                lat: 36.154_f64.next_up(),
                lng: -95.9928,
            },
            Place {
                lat: 89.99,
                lng: 180.0,
            },
            Place {
                lat: -89.99,
                lng: 0.0,
            },
            Place {
                lat: 90.0,
                lng: -120.0,
            },
            Place {
                lat: -90.0,
                lng: 30.0,
            },
            Place {
                lat: 0.0,
                lng: -179.999,
            },
            Place {
                lat: 0.0,
                lng: 179.999,
            },
            Place {
                lat: 60.0,
                lng: -179.5,
            },
            Place {
                lat: -60.0,
                lng: 179.5,
            },
            Place {
                lat: 60.0,
                lng: 0.0,
            },
            Place {
                lat: 60.0,
                lng: 180.0,
            },
            Place {
                lat: 0.0,
                lng: 180.0,
            },
            Place {
                lat: 0.0,
                lng: -180.0,
            },
        ];
        for place in places {
            for shop in shops {
                let d = metres(place, shop);
                // Test right around the exact geodesic distance (within 1 metre inside & outside).
                for most in [
                    0.0,
                    -1.0,
                    (d - 1.0).max(0.0),
                    d,
                    d + 1.0,
                    d + 1e-6,
                    f64::INFINITY,
                    f64::NAN,
                ] {
                    let bounds = Bounds::new(place, most);
                    if d <= most {
                        assert!(
                            bounds.might_contain(shop),
                            "false negative: place={place:?}, shop={shop:?}, d={d}, most={most}"
                        );
                    }
                }
            }
        }
        // Out-of-range and NaN coordinates fall through safely.
        let b = Bounds::new(
            Place {
                lat: 36.0,
                lng: -96.0,
            },
            10_000.0,
        );
        assert!(b.might_contain(Place {
            lat: f64::NAN,
            lng: -96.0
        }));
        assert!(b.might_contain(Place {
            lat: 95.0,
            lng: -96.0
        }));
        assert!(b.might_contain(Place {
            lat: 36.0,
            lng: 200.0
        }));
        // Clearly distant shops are rejected.
        assert!(!b.might_contain(Place {
            lat: 40.7128,
            lng: -74.0060
        }));
        assert!(!b.might_contain(Place {
            lat: 36.0,
            lng: -120.0
        }));
    }
}
