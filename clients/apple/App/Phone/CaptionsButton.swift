import ChurnPlayback
import SwiftUI

/// Captions on or off for what plays next, under Play on a title page: a tap
/// turns them on or off. iPhone's player has no place for it; captions it
/// draws follow this setting.
struct CaptionsButton: View {
    @State private var choice = CaptionsChoice.shared

    var body: some View {
        Button {
            choice.set(!choice.on)
        } label: {
            ActionLabel(choice.on ? Text("Captions On") : Text("Captions Off"), highlighted: choice.on) {
                Image(systemName: choice.on ? "captions.bubble.fill" : "captions.bubble")
                    .contentTransition(.symbolEffect(.replace))
            }
        }
        .buttonStyle(.plain)
        .pointerHover()
        .sensoryFeedback(.selection, trigger: choice.on)
        .accessibilityLabel(Text("Captions"))
        .accessibilityValue(Text(choice.on ? "On" : "Off"))
        .accessibilityAddTraits(choice.on ? .isSelected : [])
    }
}

/// A secondary action under Play: a round glass button with a short caption
/// beneath, sharing a row with the others. At the largest text sizes, where a
/// caption can't fit, it is a wide button with its words beside the icon.
struct ActionLabel<Icon: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let title: Text
    var highlighted = false
    let icon: Icon

    init(_ title: Text, highlighted: Bool = false, @ViewBuilder icon: () -> Icon) {
        self.title = title
        self.highlighted = highlighted
        self.icon = icon()
    }

    var body: some View {
        if typeSize.isAccessibilitySize { wide } else { round }
    }

    private var wide: some View {
        HStack(spacing: 12) {
            icon.foregroundStyle(highlighted ? Brand.accent : .primary)
            title.multilineTextAlignment(.center)
        }
        .font(.body)
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity)
        .glassEffect(.regular.interactive(), in: .capsule)
        .contentShape(.capsule)
    }

    private var round: some View {
        VStack(spacing: 6) {
            icon
                .font(.title3)
                .foregroundStyle(highlighted ? Brand.accent : .primary)
                .frame(width: 54, height: 54)
                .glassEffect(.regular.interactive(), in: .circle)
            title
                .font(.caption)
                .foregroundStyle(Brand.quiet)
                .multilineTextAlignment(.center)
                .lineLimit(2)
        }
        .frame(maxWidth: 84)
        .contentShape(.rect)
    }
}

#if os(iOS)
/// The round buttons under Play side by side, or one under another at the full
/// width when the text is too large for their captions to fit in a row.
struct ActionRow<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.screenLayout) private var layout
    @ViewBuilder let content: Content

    var body: some View {
        let stacked = typeSize.isAccessibilitySize
        let arrangement = stacked
            ? AnyLayout(VStackLayout(spacing: 10))
            : AnyLayout(HStackLayout(alignment: .top, spacing: 4))
        arrangement { content }
            .frame(maxWidth: stacked && layout.isLarge ? 420 : nil)
    }
}
#endif
