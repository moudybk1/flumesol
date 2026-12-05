//! Fee rules and the pool price, in integers.
//!
//! These mirror `apps/web/lib/flume/fees.ts` and `apps/web/lib/pmamm.ts`, which
//! is what a trader is quoted. The price uses the same normal-CDF approximation
//! as the client (Abramowitz & Stegun 7.1.26) so both round to the same bps.

pub const BPS: u64 = 10_000;
pub const MAX_SURCHARGE_BPS: u64 = 100;

/// Volume still counted against a pass's hourly cap. It drains linearly over an
/// hour from the last USDC-in order, so a burst can never exceed the cap the way
/// a window that resets in one step allows. Mirrors `hourVolumeUsed` in fees.ts.
pub fn hour_volume_used(volume: u64, window_start: i64, now: i64, hour_secs: i64) -> u64 {
    let elapsed = now.saturating_sub(window_start).max(0);
    if elapsed >= hour_secs {
        return 0;
    }
    (volume as u128 * (hour_secs - elapsed) as u128 / hour_secs as u128) as u64
}

pub const fn is_usdc_in(direction: u8) -> bool {
    direction <= 1
}
pub const fn is_usdc_out(direction: u8) -> bool {
    direction == 2 || direction == 3
}

/// A creator fee reaching the vault: 80% LP Shield, 20% human rebate surplus.
pub fn split_creator_fee(amount: u64) -> (u64, u64) {
    let shield = (amount as u128 * 80 / 100) as u64;
    (shield, amount - shield)
}

/// A public-channel surcharge: 85% LP Shield, 15% protocol treasury.
pub fn split_surcharge(amount: u64) -> (u64, u64) {
    let shield = (amount as u128 * 85 / 100) as u64;
    (shield, amount - shield)
}

/// Router surcharge on a public-channel order (master pack 01 §3.4). Only a
/// USDC buy that pushes the pool further from 50/50 pays it: YES above 55%, NO
/// below 45%. 25 bps floor, steeper when the price moved within 25 slots, 100 bps cap.
pub fn surcharge_bps(current_yes_bps: u16, last_yes_bps: u16, slots_elapsed: u64, direction: u8) -> u64 {
    let worsens_skew =
        (direction == 0 && current_yes_bps > 5_500) || (direction == 1 && current_yes_bps < 4_500);
    if !worsens_skew {
        return 0;
    }
    let dp = current_yes_bps.abs_diff(last_yes_bps) as u64;
    let raw = if slots_elapsed < 25 { 25 + 2 * dp } else { 25 + dp / 2 };
    raw.min(MAX_SURCHARGE_BPS)
}

// Q56 fixed point: enough headroom in an i128 for products of values below 16.
const FRAC: u32 = 56;
const ONE: i128 = 1 << FRAC;
const INV_SQRT2: i128 = 50_952_413_380_206_181;
const LN2: i128 = 49_946_518_145_322_874;
// Abramowitz & Stegun 7.1.26.
const P: i128 = 23_605_426_494_238_254;
const A1: i128 = 18_362_407_289_186_808;
const A2: i128 = -20_500_150_307_803_558;
const A3: i128 = 102_423_654_308_910_443;
const A4: i128 = -104_710_638_836_958_095;
const A5: i128 = 76_482_321_512_534_743;
/// 1/n for n = 1..=17.
const RECIP: [i128; 17] = [
    72_057_594_037_927_936,
    36_028_797_018_963_968,
    24_019_198_012_642_645,
    18_014_398_509_481_984,
    14_411_518_807_585_587,
    12_009_599_006_321_323,
    10_293_942_005_418_277,
    9_007_199_254_740_992,
    8_006_399_337_547_548,
    7_205_759_403_792_794,
    6_550_690_367_084_358,
    6_004_799_503_160_661,
    5_542_891_849_071_380,
    5_146_971_002_709_138,
    4_803_839_602_528_529,
    4_503_599_627_370_496,
    4_238_682_002_231_055,
];
/// |z| at and beyond which the price is 0 or 10_000 bps, as in the client.
const Z_LIMIT: i128 = 8 * ONE;

fn mul(a: i128, b: i128) -> i128 {
    (a * b) >> FRAC
}

/// e^(-y) for 0 <= y <= 32.
fn exp_neg(y: i128) -> i128 {
    let k = y / LN2;
    let f = y - k * LN2;
    // e^(-f) = 1 - f(1 - f/2(1 - f/3(...))), f < ln 2.
    let mut r = ONE;
    for recip in RECIP.iter().rev() {
        r = ONE - mul(mul(f, *recip), r);
    }
    r >> k
}

/// Φ(z) in basis points, rounded half up.
pub fn cdf_bps(z: i128) -> u16 {
    if z >= Z_LIMIT {
        return 10_000;
    }
    if z <= -Z_LIMIT {
        return 0;
    }
    let x = mul(z.abs(), INV_SQRT2);
    let t = (ONE << FRAC) / (ONE + mul(P, x));
    let poly = mul(mul(mul(mul(mul(A5, t) + A4, t) + A3, t) + A2, t) + A1, t);
    let erf = ONE - mul(poly, exp_neg(mul(x, x)));
    let phi = if z >= 0 { (ONE + erf) >> 1 } else { (ONE - erf) >> 1 };
    ((phi * BPS as i128 + (ONE >> 1)) >> FRAC).clamp(0, BPS as i128) as u16
}

fn isqrt(n: u128) -> u128 {
    if n == 0 {
        return 0;
    }
    let mut x = 1u128 << ((128 - n.leading_zeros()).div_ceil(2));
    loop {
        let y = (x + n / x) >> 1;
        if y >= x {
            return x;
        }
        x = y;
    }
}

/// YES price of a PREDICT pool in basis points:
/// Φ((reserve_no − reserve_yes) / (l_zero · √(end_ts − last_accrual_ts))).
///
/// `l_zero` and the reserves are PREDICT's fixed-point values; only their
/// ratio matters, so the scale cancels. The stored reserves are as of the last
/// accrual, and rescaling them to now leaves this ratio unchanged.
/// A pool with no liquidity is priced at 50%, as the client does.
pub fn yes_price_bps(l_zero: u128, reserve_yes: u128, reserve_no: u128, end_ts: i64, last_accrual_ts: i64) -> u16 {
    if l_zero == 0 {
        return 5_000;
    }
    let yes_side = reserve_no >= reserve_yes;
    let saturated = if yes_side { 10_000 } else { 0 };
    let diff = reserve_no.abs_diff(reserve_yes);

    // Shift both down to 62 bits so the quotient below cannot overflow.
    let shift = (128 - diff.max(l_zero).leading_zeros()).saturating_sub(62);
    let (diff, l_zero) = (diff >> shift, l_zero >> shift);
    if l_zero == 0 {
        return saturated;
    }
    let ratio = (diff << 64) / l_zero; // Q64

    let dt = end_ts.saturating_sub(last_accrual_ts).max(1) as u128;
    // √dt with 48 fractional bits, or 32 for a dt beyond 2^32 seconds.
    let (root, root_frac) = if dt < 1 << 32 { (isqrt(dt << 96), 48) } else { (isqrt(dt << 64), 32) };
    let up = FRAC + root_frac - 64;
    if ratio.leading_zeros() <= up {
        return saturated;
    }
    let z = ((ratio << up) / root).min(Z_LIMIT as u128) as i128;
    cdf_bps(if yes_side { z } else { -z })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The client's `capitalPhi` (apps/web/lib/pmamm.ts), in f64.
    fn client_phi(z: f64) -> f64 {
        if z < -8.0 {
            return 0.0;
        }
        if z > 8.0 {
            return 1.0;
        }
        let (a1, a2, a3, a4, a5, p) =
            (0.254829592, -0.284496736, 1.421413741, -1.453152027, 1.061405429, 0.3275911);
        let sign = if z < 0.0 { -1.0 } else { 1.0 };
        let x = z.abs() / std::f64::consts::SQRT_2;
        let t = 1.0 / (1.0 + p * x);
        let erf = 1.0 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * (-x * x).exp();
        0.5 * (1.0 + sign * erf)
    }
    /// `priceToBps`: Math.round rounds half up.
    fn client_bps(price: f64) -> u16 {
        (price * 10_000.0 + 0.5).floor() as u16
    }
    /// True when f64 noise could tip the rounding either way.
    fn on_rounding_edge(price: f64) -> bool {
        let frac = (price * 10_000.0).fract();
        (frac - 0.5).abs() < 1e-7
    }
    fn fixed(v: f64) -> u128 {
        (v * (1u128 << 48) as f64) as u128
    }

    #[test]
    fn cdf_matches_the_client_across_the_range() {
        let mut checked = 0;
        for i in -90_000..=90_000 {
            let z = i as f64 / 10_000.0;
            let expected = client_phi(z);
            if on_rounding_edge(expected) {
                continue;
            }
            let got = cdf_bps((z * ONE as f64) as i128);
            assert_eq!(got, client_bps(expected), "z = {z}");
            checked += 1;
        }
        assert!(checked > 179_000);
        assert_eq!(cdf_bps(0), 5_000);
        assert_eq!(cdf_bps(i128::MAX), 10_000);
        assert_eq!(cdf_bps(i128::MIN + 1), 0);
    }

    #[test]
    fn pool_price_matches_the_client_formula() {
        // (l_zero, reserve_yes, reserve_no, seconds to expiry at last accrual)
        let pools = [
            (4_250_000.0, 498_677_850.0, 498_677_850.0, 86_400.0),
            (4_250_000.0, 300_000_000.0, 700_000_000.0, 86_400.0),
            (4_250_000.0, 900_000_000.0, 120_000_000.0, 43_200.0),
            (12.5, 1_000.0, 2_500.0, 3_600.0),
            (9.0e11, 4.0e14, 1.0e15, 2_592_000.0),
            (3.3e6, 1.0e9, 1.02e9, 1.0),
            (1.0, 0.0, 5.0e12, 60.0),
            (1.0, 5.0e12, 0.0, 60.0),
        ];
        for (l0, x, y, dt) in pools {
            let expected = client_phi((y - x) / (l0 * f64::sqrt(dt)));
            if on_rounding_edge(expected) {
                continue;
            }
            let got = yes_price_bps(fixed(l0), fixed(x), fixed(y), 1_000_000 + dt as i64, 1_000_000);
            assert_eq!(got, client_bps(expected), "pool {l0} {x} {y} {dt}");
        }
        // A sweep of prices on one pool.
        for i in -4_000..=4_000 {
            let (l0, dt) = (4_250_000.0_f64, 50_000.0_f64);
            let u = i as f64 / 1_000.0;
            let y = 2.0e10 + u * l0 * dt.sqrt();
            let expected = client_phi((y - 2.0e10) / (l0 * dt.sqrt()));
            if on_rounding_edge(expected) {
                continue;
            }
            let got = yes_price_bps(fixed(l0), fixed(2.0e10), fixed(y), dt as i64, 0);
            assert_eq!(got, client_bps(expected), "u = {u}");
        }
    }

    #[test]
    fn pool_price_edges() {
        assert_eq!(yes_price_bps(0, 5, 9, 100, 0), 5_000, "no liquidity");
        assert_eq!(yes_price_bps(fixed(1.0), 0, u128::MAX >> 1, 100, 0), 10_000);
        assert_eq!(yes_price_bps(fixed(1.0), u128::MAX >> 1, 0, 100, 0), 0);
        assert_eq!(yes_price_bps(1, 0, u128::MAX, 100, 0), 10_000);
        assert_eq!(yes_price_bps(u128::MAX, 0, u128::MAX, i64::MAX, 0), yes_price_bps(1 << 60, 0, 1 << 60, i64::MAX, 0));
        // Past expiry the pool is priced with one second left, as the client does.
        assert_eq!(
            yes_price_bps(fixed(10.0), fixed(100.0), fixed(105.0), 50, 900),
            yes_price_bps(fixed(10.0), fixed(100.0), fixed(105.0), 1, 0)
        );
    }

    #[test]
    fn isqrt_is_the_floor_root() {
        for n in [0u128, 1, 2, 3, 4, 15, 16, 17, 1 << 64, (1 << 64) + 1, u128::MAX] {
            let r = isqrt(n);
            assert!(r * r <= n);
            assert!(r == u64::MAX as u128 || (r + 1) * (r + 1) > n);
        }
    }

    #[test]
    fn surcharge_matches_the_client_vectors() {
        // apps/web/lib/flume.test.ts, "surcharge: ..."
        assert_eq!(surcharge_bps(6000, 6000, 100, 1), 0);
        assert_eq!(surcharge_bps(5200, 5000, 1, 0), 0);
        assert_eq!(surcharge_bps(6000, 6000, 100, 0), 25);
        assert_eq!(surcharge_bps(6000, 5980, 10, 0), 25 + 2 * 20);
        assert_eq!(surcharge_bps(6000, 5980, 25, 0), 25 + 10);
        assert_eq!(surcharge_bps(4000, 4100, 3, 1), 100);
        for direction in 2..=5 {
            assert_eq!(surcharge_bps(6000, 6000, 100, direction), 0);
        }
        assert_eq!(surcharge_bps(5500, 0, 0, 0), 0, "55% exactly is not skewed");
        assert_eq!(surcharge_bps(4500, 10_000, 0, 1), 0, "45% exactly is not skewed");
    }

    #[test]
    fn splits_match_the_client_and_lose_nothing() {
        assert_eq!(split_creator_fee(2_000_000), (1_600_000, 400_000));
        assert_eq!(split_surcharge(1_000_000), (850_000, 150_000));
        for amount in [0u64, 1, 2, 3, 4, 5, 7, 19, 20, 99, 101, 1_234_567, u64::MAX] {
            // Math.floor(amount * 0.8) and Math.floor(amount * 0.85) for exact inputs.
            let (shield, surplus) = split_creator_fee(amount);
            assert_eq!(shield as u128, amount as u128 * 4 / 5);
            assert_eq!(shield + surplus, amount);
            let (shield, treasury) = split_surcharge(amount);
            assert_eq!(shield as u128, amount as u128 * 17 / 20);
            assert_eq!(shield + treasury, amount);
        }
    }
}
