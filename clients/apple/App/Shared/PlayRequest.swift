/// A movie or episode to play, on iPhone, iPad and Mac. Codable, so a Mac
/// player window can be restored with it.
struct PlayRequest: Identifiable, Hashable, Codable {
    let itemId: String
    let title: String
    /// Nil resumes where Churn says playback stopped; 0 starts from the beginning.
    var startSeconds: Double?
    var id: String { itemId }
}
