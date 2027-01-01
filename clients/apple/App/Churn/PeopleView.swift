import ChurnAPI
import SwiftUI

/// Who's watching: everyone paired on this Apple TV, and a way to add someone.
/// Each person pairs from their own phone, so the TV watches as them.
struct PeopleView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(spacing: 64) {
            Text("Who's watching?").font(.system(size: 64, weight: .bold))
            HStack(spacing: 60) {
                ForEach(model.household?.people ?? []) { person in
                    Button {
                        Task { await model.choose(person) }
                    } label: {
                        PersonLabel(name: person.name, current: person.id == model.watching?.id && model.client != nil)
                    }
                    .buttonStyle(.borderless)
                }
                Button { model.addPerson() } label: {
                    PersonLabel(name: String(localized: "Add someone"), symbol: "plus")
                }
                .buttonStyle(.borderless)
            }
            .focusSection()
            if let message = model.message {
                Text(message).foregroundStyle(.secondary).font(.callout)
            }
            Text("Someone new pairs this Apple TV from their phone, signed in to Churn as themselves.")
                .font(.callout).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// A round badge with an initial (or a symbol), and the name under it.
struct PersonLabel: View {
    let name: String
    var symbol: String?
    var current = false

    var body: some View {
        VStack(spacing: 20) {
            ZStack {
                Circle().fill(.quaternary)
                if let symbol {
                    Image(systemName: symbol).font(.system(size: 72, weight: .semibold))
                } else {
                    Text(verbatim: name.first.map { String($0).uppercased() } ?? "?")
                        .font(.system(size: 96, weight: .semibold))
                }
            }
            .frame(width: 220, height: 220)
            .accessibilityHidden(true)
            Text(verbatim: name.isEmpty ? "–" : name).font(.headline)
            if current {
                Text("Watching now").font(.callout).foregroundStyle(.secondary)
            }
        }
    }
}
