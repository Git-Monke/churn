import ChurnAPI
import SwiftUI

// What the TV, iPhone, iPad and Mac apps share for finding something new:
// how Learn's subjects look, and what a page says when Churn has nothing.

// MARK: Topics

/// How a Learn subject looks: a symbol and two colours for its tile and banner.
/// The ids are Churn's own, so a tile opens the same subject page as the web.
struct Topic: Identifiable, Hashable {
    let id: String
    let label: String
    let symbol: String
    let colors: [Color]

    var subject: LearnSubject { LearnSubject(id: id, label: label) }

    /// Churn's subjects, in its order. Shown even before Churn lists them, so
    /// the page always has somewhere to start.
    static let all: [Topic] = [
        Topic(id: "science", label: String(localized: "Science"), symbol: "atom",
              colors: [Color(red: 0.05, green: 0.55, blue: 0.65), Color(red: 0.10, green: 0.20, blue: 0.55)]),
        Topic(id: "space", label: String(localized: "Space"), symbol: "moon.stars.fill",
              colors: [Color(red: 0.30, green: 0.18, blue: 0.62), Color(red: 0.05, green: 0.04, blue: 0.20)]),
        Topic(id: "nature", label: String(localized: "Nature & wildlife"), symbol: "leaf.fill",
              colors: [Color(red: 0.30, green: 0.62, blue: 0.25), Color(red: 0.05, green: 0.30, blue: 0.20)]),
        Topic(id: "history", label: String(localized: "History"), symbol: "building.columns.fill",
              colors: [Color(red: 0.75, green: 0.52, blue: 0.25), Color(red: 0.35, green: 0.18, blue: 0.08)]),
        Topic(id: "technology", label: String(localized: "Technology"), symbol: "cpu.fill",
              colors: [Color(red: 0.10, green: 0.70, blue: 0.90), Color(red: 0.08, green: 0.25, blue: 0.60)]),
        Topic(id: "design", label: String(localized: "Art & design"), symbol: "paintpalette.fill",
              colors: [Color(red: 0.95, green: 0.45, blue: 0.55), Color(red: 0.90, green: 0.55, blue: 0.15)]),
        Topic(id: "music", label: String(localized: "Music"), symbol: "music.note",
              colors: [Color(red: 0.65, green: 0.25, blue: 0.80), Color(red: 0.90, green: 0.30, blue: 0.50)]),
        Topic(id: "food", label: String(localized: "Food"), symbol: "fork.knife",
              colors: [Color(red: 0.98, green: 0.62, blue: 0.20), Color(red: 0.80, green: 0.20, blue: 0.15)]),
        Topic(id: "sport", label: String(localized: "Sport"), symbol: "figure.run",
              colors: [Color(red: 0.90, green: 0.25, blue: 0.20), Color(red: 0.55, green: 0.08, blue: 0.20)]),
        Topic(id: "society", label: String(localized: "Society & politics"), symbol: "person.3.fill",
              colors: [Color(red: 0.35, green: 0.45, blue: 0.70), Color(red: 0.15, green: 0.18, blue: 0.35)]),
        Topic(id: "money", label: String(localized: "Money & business"), symbol: "chart.line.uptrend.xyaxis",
              colors: [Color(red: 0.15, green: 0.65, blue: 0.50), Color(red: 0.05, green: 0.30, blue: 0.35)]),
        Topic(id: "health", label: String(localized: "Health & mind"), symbol: "brain.head.profile",
              colors: [Color(red: 0.35, green: 0.80, blue: 0.75), Color(red: 0.10, green: 0.40, blue: 0.55)]),
        Topic(id: "crime", label: String(localized: "Crime & justice"), symbol: "magnifyingglass",
              colors: [Color(red: 0.45, green: 0.12, blue: 0.15), Color(red: 0.10, green: 0.08, blue: 0.10)]),
        Topic(id: "travel", label: String(localized: "Places & cultures"), symbol: "globe.americas.fill",
              colors: [Color(red: 0.15, green: 0.55, blue: 0.85), Color(red: 0.10, green: 0.65, blue: 0.55)]),
    ]

    /// The look for a subject Churn lists, by id; one this app doesn't know
    /// yet still gets a tile.
    static func of(_ subject: LearnSubject) -> Topic {
        if let known = all.first(where: { $0.id == subject.id }) {
            return Topic(id: known.id, label: subject.label, symbol: known.symbol, colors: known.colors)
        }
        return Topic(id: subject.id, label: subject.label, symbol: "sparkles",
                     colors: [Color(red: 0.40, green: 0.40, blue: 0.50), Color(red: 0.15, green: 0.15, blue: 0.20)])
    }
}

/// What a page shows when Churn has nothing for it.
func serviceNote(_ state: String, detail: String?) -> String? {
    switch state {
    case "ok": nil
    case "no_key": String(localized: "Add a TMDB key in Churn's settings on the web for more.")
    case "invalid_key": String(localized: "Churn's TMDB key was refused. Check it in Churn's settings on the web.")
    default: detail ?? String(localized: "Churn couldn't reach Radarr (\(state)).")
    }
}


/// Discover's rows split around the Learn banner, which sits just below
/// Trending. With no Trending row it comes after Recommended, before the rest.
func rowsAroundLearn(_ rows: [DiscoverRow]) -> (above: ArraySlice<DiscoverRow>, below: ArraySlice<DiscoverRow>) {
    let cut = rows.firstIndex { $0.id == "trending" }.map { $0 + 1 } ?? 0
    return (rows[..<cut], rows[cut...])
}
