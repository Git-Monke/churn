import Foundation

/// Finds the library title Siri was asked to play ("Play South Park in Churn").
/// Siri passes what was said as plain text, so this forgives what speech loses:
/// case, accents, punctuation and a leading "the".
public enum SpokenTitle {
    /// The best match in the library, or nil if nothing is close enough.
    ///
    /// A name equal to what was said beats one that starts with it, which beats
    /// one containing it as whole words. Among equals: the asked-for kind
    /// (movie or show), then the shorter name, then the newer one.
    public static func match(_ term: String, in library: [LibraryItem],
                             kind: LibraryItem.Kind? = nil) -> LibraryItem? {
        let wanted = normalize(term)
        guard wanted.count >= 2 else { return nil }
        let scored = library.compactMap { item -> (item: LibraryItem, rank: Int)? in
            let name = normalize(item.name)
            if name == wanted { return (item, 0) }
            if name.hasPrefix(wanted + " ") { return (item, 1) }
            if " \(name) ".contains(" \(wanted) ") { return (item, 2) }
            return nil
        }
        return scored.min { a, b in
            if a.rank != b.rank { return a.rank < b.rank }
            let aKind = a.item.type == kind, bKind = b.item.type == kind
            if aKind != bKind { return aKind }
            if a.item.name.count != b.item.name.count { return a.item.name.count < b.item.name.count }
            return (a.item.year ?? 0) > (b.item.year ?? 0)
        }?.item
    }

    /// Lower case, no accents, letters and digits separated by single spaces,
    /// "&" read as "and", and no leading article.
    static func normalize(_ text: String) -> String {
        let folded = text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
            .replacingOccurrences(of: "&", with: " and ")
        let words = folded.split { !$0.isLetter && !$0.isNumber }.map(String.init)
        let trimmed = words.count > 1 && ["the", "a", "an"].contains(words[0]) ? Array(words.dropFirst()) : words
        return trimmed.joined(separator: " ")
    }
}
