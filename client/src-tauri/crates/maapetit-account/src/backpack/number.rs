//! A number of the inventory: how many there are of a thing, and how sure that is.
//!
//! It stands below everything that keeps numbers, the `ingredients` and the tabs of the backpack (`tab`) alike, and knows
//! nothing of either. Two places can show one thing: which of them counts is said here, and nowhere else.
use serde::Serialize;

use crate::account_files::during;

pub(super) const MAX_COUNT: u64 = 999_999;

/// How many there are of one star level, or of a thing without levels. What was used since it was
/// read is off the count.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Number {
    /// `None`: it is there, but nobody could read how many. Never of an ingredient.
    pub count: Option<u64>,
    /// When it was read or typed in.
    pub at: Option<String>,
    pub typed: bool,
    /// The last look at its place did not show it, and could not tell.
    pub old: bool,
}

impl Number {
    pub(super) fn read(count: Option<u64>, at: &str) -> Self {
        Self { count, at: Some(at.to_string()), typed: false, old: false }
    }

    pub(super) fn typed(count: u64, at: &str) -> Self {
        Self { typed: true, ..Self::read(Some(count), at) }
    }

    /// Typed in after a look began, at `since`, and before what it read is saved.
    pub(super) fn typed_during(&self, since: &str, until: &str) -> bool {
        self.typed && self.at.as_deref().is_some_and(|at| during(at, since, until))
    }

    pub(super) fn into_old(self) -> Self {
        Self { old: true, ..self }
    }

    /// Units taken out, or put `back`.
    pub(super) fn moved(self, units: u64, back: bool) -> Self {
        let moved = |have: u64| if back { (have + units).min(MAX_COUNT) } else { have.saturating_sub(units) };
        Self { count: self.count.map(moved), ..self }
    }
}

/// What is known of one star level, or of a thing without levels.
#[derive(Serialize)]
pub(super) struct Level {
    /// Surely there.
    pub count: u64,
    /// And no more than that, as far as the looks and what was read can tell.
    pub sure: bool,
    /// How many there were before the last look, which could not tell; null when nobody could read that.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old: Option<Option<u64>>,
    /// A stack was seen whose number nobody could read.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub unread: bool,
    /// A stack that nobody recognized may be this, or more of it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub maybe: bool,
    /// When the number, or the old one, was read or typed in, or the stack seen.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub typed: bool,
}

impl Level {
    /// `none`: without a number there is none.
    pub(super) fn new(number: Option<&Number>, none: bool) -> Self {
        let stands = number.filter(|number| !number.old);
        let count = stands.and_then(|number| number.count);
        Self {
            count: count.unwrap_or(0),
            sure: count.is_some() || (number.is_none() && none),
            old: number.filter(|number| number.old).map(|number| number.count),
            unread: stands.is_some_and(|number| number.count.is_none()),
            maybe: false,
            at: number.and_then(|number| number.at.clone()),
            typed: number.is_some_and(|number| number.typed),
        }
    }
}

/// What the last scan left known of the things it is about.
#[derive(Serialize)]
pub(super) struct Summary {
    pub at: Option<String>,
    /// Cells that nobody recognized.
    pub unknown: u64,
    /// The list was seen from its top to its end. Only said where it was not.
    #[serde(skip_serializing_if = "Clone::clone")]
    pub whole: bool,
    /// Things that are there, and those of them whose number is not certain.
    pub found: usize,
    pub unread: usize,
    /// Things with only an old number.
    pub old: usize,
}

/// A thing on a tab.
pub(super) struct Shown<'a, T> {
    /// The tab, or what it says of the thing.
    pub tab: T,
    pub number: &'a Number,
    /// This tab shows all things of its kind (`Material::tab`), others only some.
    pub home: bool,
}

/// Which tab counts for a thing that several of them show.
///
/// The one with the number that was read or typed in last, and of two from one scan the one that shows all things of its
/// kind. A tab where nobody could read the number says only that there is some. It counts when no tab has a number, or
/// when it was scanned after a last number that is an old one or says that there is none.
pub(super) fn which_tab_counts<'a, T>(shown: impl IntoIterator<Item = Shown<'a, T>>) -> Option<T> {
    let (counted, unread): (Vec<_>, Vec<_>) = shown.into_iter().partition(|shown| shown.number.count.is_some());
    let last = |shown: Vec<Shown<'a, T>>| shown.into_iter().max_by_key(|shown| (&shown.number.at, shown.number.typed, shown.home));
    let doubted = |number: &Number, seen: &Number| (number.old || number.count == Some(0)) && seen.at > number.at;
    match (last(counted), last(unread)) {
        (Some(counted), Some(unread)) if doubted(counted.number, unread.number) => Some(unread.tab),
        (counted, unread) => counted.or(unread).map(|shown| shown.tab),
    }
}
