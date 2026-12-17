//! A small seeded random number generator (mulberry32): the same seed gives the same
//! sequence on every machine, so traffic seeded the same plays out the same.

#[derive(Clone, Debug)]
pub struct Rng {
    state: u32,
}

impl Rng {
    pub fn new(seed: u32) -> Rng {
        Rng { state: if seed == 0 { 0x9e37_79b9 } else { seed } }
    }

    /// Uniform in [0, 1).
    pub fn uniform(&mut self) -> f64 {
        self.state = self.state.wrapping_add(0x6d2b_79f5);
        let mut t = self.state;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        f64::from(t ^ (t >> 14)) / 4_294_967_296.0
    }

    /// Uniform in [a, b).
    pub fn range(&mut self, a: f64, b: f64) -> f64 {
        a + (b - a) * self.uniform()
    }

    /// An integer in [0, n) (n > 0).
    pub fn int(&mut self, n: usize) -> usize {
        ((libm::floor(self.uniform() * n as f64)) as usize).min(n - 1)
    }

    /// An index picked with probability proportional to its weight (all weights >= 0).
    pub fn weighted(&mut self, weights: &[f64]) -> usize {
        let total: f64 = weights.iter().sum();
        if total <= 0.0 {
            return self.int(weights.len());
        }
        let mut r = self.uniform() * total;
        for (i, w) in weights.iter().enumerate() {
            r -= w;
            if r < 0.0 {
                return i;
            }
        }
        weights.len() - 1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_the_typescript_mulberry32() {
        // The first values of the TypeScript Rng(1) (packages/traffic before the port).
        let mut r = Rng::new(1);
        let got: Vec<u32> = (0..3).map(|_| (r.uniform() * 4_294_967_296.0) as u32).collect();
        assert_eq!(got, vec![2_693_262_067, 11_749_833, 2_265_367_787]);
    }
}
