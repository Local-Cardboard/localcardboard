//! Shop distances as PostGIS measures them on `geography`: Karney's geodesic on the WGS84
//! ellipsoid, with PostGIS's flattening (worked out from its two axes) and its storing of
//! points in radians, so the miles match the Postgres engine's to the last digit.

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

/// A degree value after PostGIS's trip through radians.
fn through_radians(x: f64) -> f64 {
    (PI * x / 180.0) * 180.0 / PI
}

/// The distance from a shop to a place, in metres.
pub fn metres(place: Place, shop: Place) -> f64 {
    WGS84.inverse(
        through_radians(shop.lat),
        through_radians(shop.lng),
        through_radians(place.lat),
        through_radians(place.lng),
    )
}

/// Metres as the miles a search shows: rounded to 1e-8 metres first.
pub fn miles_of(metres: f64) -> f64 {
    (metres * 1e8).round() / 1e8 / METRES_PER_MILE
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
        let tulsa = Place {
            lat: 36.154,
            lng: -95.9928,
        };
        assert_eq!(metres(tulsa, tulsa), 0.0);
        // Each against ST_Distance on geography (PostGIS 3.6, PROJ 9.7).
        let okc = Place {
            lat: 35.4676,
            lng: -97.5164,
        };
        assert_eq!(rounded(tulsa, okc), 157_355.850_293_82);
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
        assert_eq!(rounded(tulsa, shop), 17_468.295_932_21);
        assert_eq!(
            miles_of(metres(tulsa, shop)),
            17_468.295_932_21 / METRES_PER_MILE
        );
    }
}
