import KondisCore
import SwiftUI

/// The sport to record, chosen before the start from a searchable sheet of popular and other sports.
struct ActivityTypePicker: View {
    let selectedSport: String
    let enabled: Bool
    let onSportChange: (String) -> Void

    @State private var open = false

    init(selectedSport: String, enabled: Bool, onSportChange: @escaping (String) -> Void) {
        self.selectedSport = selectedSport
        self.enabled = enabled
        self.onSportChange = onSportChange
    }

    var body: some View {
        Button {
            open = true
        } label: {
            HStack(spacing: 12) {
                SportIcon(sport: selectedSport)
                    .font(.system(size: 18))
                    .frame(width: 24)
                Text(sportLabel(selectedSport))
                    .font(KondisFont.bodyLarge)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.down")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Palette.textMuted)
            }
            .frame(height: 52)
        }
        .buttonStyle(.kondisSecondary)
        .disabled(!enabled)
        .accessibilityLabel(tr("choose_activity_type"))
        .accessibilityValue(sportLabel(selectedSport))
        .accessibilityIdentifier("record-sport")
        .sheet(isPresented: $open) {
            ActivityTypeSheet(selectedSport: selectedSport, onSelect: { sport in
                onSportChange(sport)
                open = false
            })
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
    }
}

private struct ActivityTypeSheet: View {
    let selectedSport: String
    let onSelect: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    var body: some View {
        let result = ActivityDetailRules.sportChoices(query: query)
        NavigationStack {
            List {
                if !result.popular.isEmpty {
                    Section {
                        ForEach(result.popular, id: \.self, content: row)
                    } header: {
                        sectionHeader(tr("popular"))
                    }
                }
                if !result.more.isEmpty {
                    Section {
                        ForEach(result.more, id: \.self, content: row)
                    } header: {
                        sectionHeader(tr("more_activities"))
                    }
                }
                if result.popular.isEmpty, result.more.isEmpty {
                    Text(tr("no_sports_found"))
                        .font(KondisFont.bodyLarge)
                        .foregroundStyle(Palette.textMuted)
                        .listRowBackground(Color.clear)
                }
            }
            .scrollContentBackground(.hidden)
            .background(Palette.page)
            .searchable(
                text: $query,
                placement: .navigationBarDrawer(displayMode: .always),
                prompt: tr("search_sports")
            )
            .navigationTitle(tr("choose_sport"))
            .navigationBarTitleDisplayMode(.inline)
            .safeAreaInset(edge: .top, spacing: 0) {
                Text(tr("select_sport_to_record"))
                    .font(KondisFont.bodyMedium)
                    .foregroundStyle(Palette.textMuted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 20)
                    .padding(.vertical, 8)
                    .background(Palette.page)
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button {
                        dismiss()
                    } label: {
                        Image(systemName: "xmark")
                    }
                    .accessibilityLabel(tr("close"))
                }
            }
        }
    }

    private func sectionHeader(_ text: String) -> some View {
        Text(text)
            .font(KondisFont.labelLarge)
            .foregroundStyle(Palette.accentText)
            .textCase(nil)
    }

    private func row(_ sport: String) -> some View {
        let selected = sport == selectedSport
        return Button {
            onSelect(sport)
        } label: {
            HStack(spacing: 16) {
                SportIcon(sport: sport)
                    .font(.system(size: 20))
                    .foregroundStyle(selected ? Palette.accentText : Palette.textMuted)
                    .frame(width: 28)
                Text(sportLabel(sport))
                    .font(selected ? KondisFont.titleMedium : KondisFont.bodyLarge)
                    .foregroundStyle(Palette.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if selected {
                    Image(systemName: "checkmark")
                        .foregroundStyle(Palette.accentText)
                        .accessibilityLabel(tr("selected"))
                }
            }
            .contentShape(Rectangle())
        }
        .listRowBackground(Palette.surface)
        .accessibilityIdentifier("sport-\(sport)")
    }
}
