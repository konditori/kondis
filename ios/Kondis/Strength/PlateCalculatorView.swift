import KondisCore
import SwiftUI

/// Where the plate calculator is beyond the calculator itself: the list of gyms, or one gym being edited.
enum PlatePage: Hashable {
    case gyms
    case gym(id: String)
}

/// StrengthLog's plate calculator for one set, in a full-height sheet over the workout: the loaded end of the bar, a
/// summary of the bar, plates and collars, and the weight, which Update set saves to the set in the
/// calculator's unit. The plates come from the active gym of that unit; the gyms are set up from here too.
/// Changes to a gym save at once. The lifter's gyms and the last error are read live from [model].
struct PlateCalculatorView: View {
    let set: StrengthSet
    let exerciseBarKg: Double?
    let model: StrengthModel
    let onClose: () -> Void
    let onSave: (StrengthSet) -> Void

    @State private var path: [PlatePage]
    @State private var unit: String
    /// A bar picked here, until the unit changes. Otherwise the exercise's own bar, else the gym's.
    @State private var barChoice: Double?
    @State private var value: String
    private let startWithSetup: Bool

    init(
        set: StrengthSet,
        exerciseBarKg: Double?,
        model: StrengthModel,
        startPage: PlatePage? = nil,
        startWithSetup: Bool = false,
        onClose: @escaping () -> Void,
        onSave: @escaping (StrengthSet) -> Void
    ) {
        self.set = set
        self.exerciseBarKg = exerciseBarKg
        self.model = model
        self.onClose = onClose
        self.onSave = onSave
        self.startWithSetup = startWithSetup
        let unit = set.enteredUnit == "lb" ? "lb" : "kg"
        let preferences = model.snapshot.document?.context.preferences ?? StrengthPreferences()
        let base = StrengthUI.gymKit(
            StrengthUI.activeGym(StrengthUI.gyms(preferences), unit: unit), exerciseBarKg: exerciseBarKg
        )
        _unit = State(initialValue: unit)
        _value = State(initialValue: StrengthUI.weightText(set.weightKg.map { StrengthUI.fromKg(base, $0) } ?? base.bar))
        let initialPath: [PlatePage]
        switch startPage {
        case .gyms: initialPath = [.gyms]
        case let .gym(id): initialPath = [.gyms, .gym(id: id)]
        case nil: initialPath = []
        }
        _path = State(initialValue: initialPath)
    }

    private var preferences: StrengthPreferences {
        model.snapshot.document?.context.preferences ?? StrengthPreferences()
    }

    var body: some View {
        let gyms = StrengthUI.gyms(preferences)
        let gym = StrengthUI.activeGym(gyms, unit: unit)
        let kit = kitFor(gym)
        let weight = StrengthEntry.number(value).flatMap { typed in
            (0 ... 2000).contains(StrengthUI.toKg(kit, typed)) ? typed : nil
        }
        NavigationStack(path: $path) {
            CalculatorPage(
                kit: kit,
                gym: gym,
                gyms: gyms,
                value: $value,
                weight: weight,
                error: StrengthUI.error(model),
                startWithSetup: startWithSetup,
                onUnit: { next in
                    guard next != unit else { return }
                    let kg = weight.map { StrengthUI.toKg(kit, $0) }
                    value = StrengthUI.weightText(kg.map { next == "lb" ? $0 / StrengthUI.kgPerLb : $0 })
                    unit = next
                    barChoice = nil
                },
                onBar: { bar in
                    barChoice = bar
                    var changed = gym
                    changed.bar = bar
                    saveGym(changed, gyms)
                },
                onSaveGym: { saveGym($0, gyms) },
                onSaveGyms: { StrengthUI.saveGyms(model, $0) },
                onEditGym: { id in path = [.gyms, .gym(id: id)] },
                onClose: onClose,
                onSave: {
                    var changed = set
                    changed.weightKg = weight.map { StrengthUI.toKg(kit, $0) }
                    changed.enteredUnit = unit
                    onSave(changed)
                }
            )
            .navigationDestination(for: PlatePage.self) { page in
                switch page {
                case .gyms:
                    GymListPage(model: model)
                case let .gym(id):
                    if let edited = gyms.first(where: { $0.id == id }) {
                        GymEditPage(initial: edited, model: model) { path = [.gyms] }
                    } else {
                        Color.clear.onAppear { path = [.gyms] }
                    }
                }
            }
        }
        .tint(Palette.accentText)
        .presentationDetents([.large])
    }

    private func kitFor(_ gym: Gym) -> PlateKit {
        var kit = StrengthUI.gymKit(gym, exerciseBarKg: exerciseBarKg)
        if let barChoice { kit.bar = barChoice }
        return kit
    }

    private func saveGym(_ gym: Gym, _ gyms: [Gym]) {
        StrengthUI.saveGyms(model, StrengthUI.withGym(gyms, gym))
    }
}

private struct CalculatorPage: View {
    let kit: PlateKit
    let gym: Gym
    let gyms: [Gym]
    @Binding var value: String
    let weight: Double?
    let error: ActionError?
    let startWithSetup: Bool
    let onUnit: (String) -> Void
    let onBar: (Double) -> Void
    let onSaveGym: (Gym) -> Void
    let onSaveGyms: ([Gym]) -> Void
    let onEditGym: (String) -> Void
    let onClose: () -> Void
    let onSave: () -> Void

    @State private var info = false
    @State private var setup = false
    @State private var openedSetup = false

    var body: some View {
        let load = StrengthUI.loadIn(kit, weight ?? kit.bar)
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let error { ActionErrorText(error: error) }
                Text(tr("strength_plates_each_side")).font(KondisFont.titleMedium)
                KondisPanel {
                    PlateStack(load: load, kit: kit)
                        .frame(height: 200)
                        .padding(12)
                        .overlay(alignment: .topTrailing) {
                            Button {
                                var changed = gym
                                changed.collarOn.toggle()
                                onSaveGym(changed)
                            } label: {
                                Image(systemName: gym.collarOn ? "lock" : "lock.open")
                                    .foregroundStyle(gym.collarOn ? Palette.accentText : Palette.textMuted)
                                    .frame(width: 44, height: 44)
                            }
                            .accessibilityLabel(tr("strength_collars_on_bar"))
                            .accessibilityAddTraits(gym.collarOn ? .isSelected : [])
                            .accessibilityIdentifier("plates-collar-toggle")
                        }
                }
                Text(tr("strength_plates_summary")).font(KondisFont.titleMedium)
                KondisPanel {
                    VStack(alignment: .leading, spacing: 10) {
                        PlateSummary(load: load, kit: kit)
                        if weight != nil, load.shortKg > 0 {
                            HStack(spacing: 8) {
                                Image(systemName: "exclamationmark.circle").accessibilityHidden(true)
                                Text(tr(
                                    kit.unit == "lb" ? "strength_plates_short_lb" : "strength_plates_short",
                                    StrengthUI.weightText(load.shortKg)
                                ))
                                .font(KondisFont.custom(14, .semibold))
                            }
                            .foregroundStyle(Palette.danger)
                            .accessibilityElement(children: .combine)
                        }
                    }
                    .padding(14)
                    .padding(.trailing, 30)
                    .overlay(alignment: .topTrailing) {
                        Button { setup = true } label: {
                            Image(systemName: "pencil").frame(width: 44, height: 44)
                        }
                        .accessibilityLabel(tr("strength_plates_setup"))
                        .accessibilityIdentifier("plates-setup")
                    }
                }
                HStack(alignment: .bottom, spacing: 12) {
                    LabeledField(
                        label: tr(kit.unit == "lb" ? "strength_weight_lb_label" : "strength_weight_kg_label")
                    ) {
                        TextField(
                            tr(kit.unit == "lb" ? "strength_weight_lb_label" : "strength_weight_kg_label"),
                            text: $value
                        )
                        .keyboardType(.decimalPad)
                        .onChange(of: value) { _, new in if new.count > 8 { value = String(new.prefix(8)) } }
                        .accessibilityIdentifier("plates-weight")
                    }
                    Button(tr("strength_update_set"), action: onSave)
                        .buttonStyle(.kondis)
                        .disabled(weight == nil)
                        .accessibilityIdentifier("plates-update-set")
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Palette.page.ignoresSafeArea())
        .navigationTitle(tr("strength_plate_calculator"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button(action: onClose) { Image(systemName: "xmark") }
                    .accessibilityLabel(tr("close"))
                    .accessibilityIdentifier("plates-close")
            }
            ToolbarItemGroup(placement: .primaryAction) {
                Button { info = true } label: { Image(systemName: "info.circle") }
                    .accessibilityLabel(tr("strength_plate_calculator_about"))
                NavigationLink(value: PlatePage.gyms) { Image(systemName: "dumbbell") }
                    .accessibilityLabel(tr("strength_gyms"))
                    .accessibilityIdentifier("plates-gyms")
            }
        }
        .alert(tr("strength_plate_calculator"), isPresented: $info) {
            Button(tr("done"), role: .cancel) {}
        } message: {
            Text(tr("strength_plates_info"))
        }
        .sheet(isPresented: $setup) {
            PlateSetup(
                kit: kit,
                gym: gym,
                gyms: gyms,
                onBar: onBar,
                onSaveGym: onSaveGym,
                onSaveGyms: onSaveGyms,
                onUnit: onUnit,
                onEdit: {
                    setup = false
                    // The gym opens over the list of gyms, so back leads to the list as it does on Android.
                    onEditGym(gym.id)
                }
            )
        }
        .onAppear {
            if startWithSetup, !openedSetup {
                openedSetup = true
                setup = true
            }
        }
    }
}

/// The bar, then each plate on a side, then the collar: what to fetch, as StrengthLog's summary lists it.
private struct PlateSummary: View {
    let load: PlateLoad
    let kit: PlateKit

    var body: some View {
        let unit = kit.unit
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(alignment: .top, spacing: 14) {
                SummaryItem(label: tr("strength_bar"), count: "×1", weight: "\(StrengthUI.weightText(kit.bar)) \(unit)") {
                    BarGlyph()
                }
                if !load.perSide.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(tr("strength_plates_per_side")).font(KondisFont.custom(14, .semibold))
                        HStack(alignment: .top, spacing: 10) {
                            ForEach(Array(load.perSide.enumerated()), id: \.offset) { _, plate in
                                SummaryItem(
                                    label: nil,
                                    count: "×\(plate.count)",
                                    weight: "\(StrengthUI.weightText(plate.weightKg)) \(unit)"
                                ) {
                                    PlateDisc(weight: plate.weightKg, kit: kit, size: 44)
                                }
                            }
                        }
                    }
                }
                if kit.collar > 0 {
                    SummaryItem(
                        label: tr("strength_collars"),
                        count: "×2",
                        weight: "\(StrengthUI.weightText(kit.collar)) \(unit)"
                    ) {
                        CollarGlyph()
                    }
                }
            }
        }
    }
}

private struct SummaryItem<Glyph: View>: View {
    let label: String?
    let count: String
    let weight: String
    @ViewBuilder let glyph: Glyph

    var body: some View {
        VStack(spacing: 4) {
            if let label { Text(verbatim: label).font(KondisFont.custom(14, .semibold)) }
            Text(verbatim: count).foregroundStyle(Palette.textMuted)
            glyph.frame(height: 44)
            Text(verbatim: weight).foregroundStyle(Palette.textMuted)
        }
        .accessibilityElement(children: .combine)
    }
}

/// A plate seen face on: a disc in its colour, with its weight on it when [label] is set.
struct PlateDisc: View {
    let weight: Double
    let kit: PlateKit
    let size: CGFloat
    var label = false

    var body: some View {
        let fill = plateFill(weight, kit)
        ZStack {
            Circle().fill(strengthColor(fill))
            Circle().stroke(Palette.borderStrong, lineWidth: 1)
            if label {
                Text(verbatim: StrengthUI.weightText(weight))
                    .font(KondisFont.custom(14, .semibold))
                    .foregroundStyle(PlateStackGeometry.luminance(fill) > 0.45 ? strengthColor(0x1E1E1E) : Color.white)
                    .minimumScaleFactor(0.6)
                    .lineLimit(1)
                    .padding(4)
            }
        }
        .frame(width: size, height: size)
    }
}

private struct BarGlyph: View {
    var body: some View {
        Canvas { context, size in
            let steel = strengthColor(0xA6ABB2)
            context.fill(
                Path(CGRect(x: 0, y: size.height * 0.4, width: size.width * 0.3, height: size.height * 0.2)),
                with: .color(steel)
            )
            context.fill(
                Path(CGRect(x: size.width * 0.3, y: 0, width: size.width * 0.1, height: size.height)),
                with: .color(strengthColor(0x686D75))
            )
            context.fill(
                Path(CGRect(x: size.width * 0.4, y: size.height * 0.25, width: size.width * 0.6, height: size.height * 0.5)),
                with: .color(steel)
            )
        }
        .frame(width: 56, height: 24)
        .accessibilityHidden(true)
    }
}

private struct CollarGlyph: View {
    var body: some View {
        RoundedRectangle(cornerRadius: 4)
            .fill(strengthColor(0x8B9098))
            .frame(width: 24, height: 36)
            .accessibilityHidden(true)
    }
}

/// The colour a plate of [weight], in the kit's unit, is drawn in: the lifter's pick, else the IWF colour of its
/// kilos.
func plateFill(_ weight: Double, _ kit: PlateKit) -> UInt32 {
    StrengthUI.colour(kit, weight).flatMap(PlateStackGeometry.parseColour)
        ?? PlateStackGeometry.iwfColour(StrengthUI.toKg(kit, weight))
}

/// One end of the bar seen from the side, to the IWF drawing: the shaft, the collar, the full sleeve with the
/// plates, and a spring clip or the gym's collar. Plates are in the kit's unit, sized by their kilos and
/// coloured as the lifter set them.
struct PlateStack: View {
    let load: PlateLoad
    let kit: PlateKit

    var body: some View {
        let plates = load.perSide.flatMap { Array(repeating: $0.weightKg, count: max($0.count, 0)) }
        let geometry = PlateStackGeometry(
            platesKg: plates.map { StrengthUI.toKg(kit, $0) },
            barKg: StrengthUI.toKg(kit, kit.bar),
            hasCollar: kit.collar > 0
        )
        let fills = plates.map { plateFill($0, kit) }
        Canvas { context, size in
            let fit = geometry.fit(width: size.width, height: size.height)
            let mid = size.height / 2
            for part in geometry.parts {
                let colour: UInt32 = switch part.kind {
                case .shaft, .sleeve: 0xA6ABB2
                case .collar, .clip: 0x686D75
                case .gymCollar: 0x8B9098
                case let .plate(index): index < fills.count ? fills[index] : 0xA6ABB2
                }
                let rect = CGRect(
                    x: fit.left + part.x * fit.scale,
                    y: mid - part.height * fit.scale / 2,
                    width: part.width * fit.scale,
                    height: part.height * fit.scale
                )
                context.fill(Path(rect), with: .color(strengthColor(colour)))
            }
        }
        .accessibilityHidden(true)
    }
}

/// The pencil's sheet: which gym, which bar, collars on or off, how many of each plate, and the unit.
private struct PlateSetup: View {
    let kit: PlateKit
    let gym: Gym
    let gyms: [Gym]
    let onBar: (Double) -> Void
    let onSaveGym: (Gym) -> Void
    let onSaveGyms: ([Gym]) -> Void
    let onUnit: (String) -> Void
    let onEdit: () -> Void

    @State private var counting: PlateRef?

    var body: some View {
        let unit = gym.unit
        let inUnit = gyms.filter { $0.unit == unit }
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                if inUnit.count > 1 {
                    Text(tr("strength_gyms")).font(KondisFont.titleMedium)
                    StrengthFlowLayout(horizontalSpacing: 8, verticalSpacing: 8) {
                        ForEach(inUnit, id: \.id) { option in
                            StrengthFilterChip(label: gymName(option), selected: option.active) {
                                onSaveGyms(StrengthUI.withActive(gyms, option.id))
                            }
                        }
                    }
                }
                SectionTitle(title: tr("strength_bars"), onEdit: onEdit)
                StrengthFlowLayout(horizontalSpacing: 8, verticalSpacing: 8) {
                    ForEach(gym.bars, id: \.self) { bar in
                        StrengthFilterChip(label: StrengthUI.weightText(bar), selected: bar == kit.bar) { onBar(bar) }
                    }
                }
                SectionTitle(title: tr("strength_collars"), onEdit: onEdit)
                HStack(spacing: 8) {
                    StrengthFilterChip(label: tr("strength_collars_off"), selected: !gym.collarOn) {
                        var changed = gym
                        changed.collarOn = false
                        onSaveGym(changed)
                    }
                    StrengthFilterChip(label: StrengthUI.weightWith(gym.collar, unit), selected: gym.collarOn) {
                        var changed = gym
                        changed.collarOn = true
                        onSaveGym(changed)
                    }
                }
                Text(tr("strength_plates_available")).font(KondisFont.titleMedium)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 12) {
                        ForEach(Array(gym.plates.enumerated()), id: \.offset) { _, plate in
                            Button { counting = PlateRef(plate: plate) } label: {
                                VStack(spacing: 4) {
                                    PlateDisc(weight: plate.weight, kit: kit, size: 52, label: true)
                                    Text(verbatim: countText(plate.count))
                                        .font(KondisFont.custom(14, .semibold))
                                        .foregroundStyle(Palette.text)
                                }
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(Text(verbatim: "\(StrengthUI.weightWith(plate.weight, unit)), \(countText(plate.count))"))
                        }
                    }
                }
                Text(tr("strength_plates_unit")).font(KondisFont.titleMedium)
                Text(tr("strength_plates_unit_hint")).foregroundStyle(Palette.textMuted)
                UnitChoice(unit: unit, onUnit: onUnit)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 24)
        }
        .presentationDetents([.medium, .large])
        .presentationBackground(Palette.raised)
        .sheet(item: $counting) { ref in
            let plate = ref.plate
            PlateCountDialog(title: StrengthUI.weightWith(plate.weight, unit), count: plate.count, onClose: {
                counting = nil
            }) { count in
                counting = nil
                var changed = gym
                changed.plates = gym.plates.map { existing in
                    guard existing.weight == plate.weight else { return existing }
                    var counted = existing
                    counted.count = count
                    return counted
                }
                onSaveGym(changed)
            }
        }
    }
}

/// A gym's plate open in a dialog, known by its weight.
private struct PlateRef: Identifiable {
    let plate: GymPlate
    var id: Double { plate.weight }
}

private struct SectionTitle: View {
    let title: String
    let onEdit: () -> Void

    var body: some View {
        HStack {
            Text(verbatim: title)
                .font(KondisFont.titleMedium)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button(tr("edit"), action: onEdit).buttonStyle(.strengthText)
        }
    }
}

private struct UnitChoice: View {
    let unit: String
    let onUnit: (String) -> Void

    var body: some View {
        StrengthChoice(
            options: ["kg", "lb"],
            selected: unit,
            label: { tr($0 == "lb" ? "strength_unit_lb_name" : "strength_unit_kg_name") },
            onSelect: onUnit
        )
        .accessibilityIdentifier("plates-unit")
    }
}

/// A chip that is on or off, as Material's filter chip.
private struct StrengthFilterChip: View {
    let label: String
    let selected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 4) {
                if selected { Image(systemName: "checkmark").font(.system(size: 12, weight: .semibold)) }
                Text(verbatim: label)
            }
            .font(KondisFont.labelLarge)
            .foregroundStyle(Palette.text)
            .padding(.horizontal, 12)
            .frame(minHeight: 32)
            .background(RoundedRectangle(cornerRadius: 8).fill(selected ? Palette.accentSoft : Color.clear))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(selected ? Palette.accentSoft : Palette.borderStrong))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// The name a gym shows: the lifter's, else the app's own for a gym in its unit.
func gymName(_ gym: Gym) -> String {
    gym.name ?? tr(gym.unit == "lb" ? "strength_gym_default_lb" : "strength_gym_default_kg")
}

private func countText(_ count: Int?) -> String { "× \(count.map(String.init) ?? "∞")" }

/// The gyms in each unit, the active one marked: StrengthLog's profiles.
private struct GymListPage: View {
    let model: StrengthModel

    @State private var adding = false

    var body: some View {
        let gyms = StrengthUI.gyms(model.snapshot.document?.context.preferences ?? StrengthPreferences())
        let onSaveGyms: ([Gym]) -> Void = { StrengthUI.saveGyms(model, $0) }
        List {
            Section {
                Text(tr("strength_gyms_hint"))
                    .foregroundStyle(Palette.textMuted)
                    .listRowBackground(Color.clear)
            }
            ForEach(["kg", "lb"], id: \.self) { unit in
                Section {
                    ForEach(gyms.filter { $0.unit == unit }, id: \.id) { gym in
                        HStack(spacing: 12) {
                            Button { onSaveGyms(StrengthUI.withActive(gyms, gym.id)) } label: {
                                Image(systemName: gym.active ? "largecircle.fill.circle" : "circle")
                                    .foregroundStyle(gym.active ? Palette.accentText : Palette.borderStrong)
                                    .font(.system(size: 22))
                            }
                            .buttonStyle(.borderless)
                            .accessibilityLabel(tr("strength_gym_use"))
                            .accessibilityAddTraits(gym.active ? .isSelected : [])
                            NavigationLink(value: PlatePage.gym(id: gym.id)) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(verbatim: gymName(gym))
                                    if gym.active {
                                        Text(tr("strength_gym_active"))
                                            .font(KondisFont.bodySmall)
                                            .foregroundStyle(Palette.textMuted)
                                    }
                                }
                            }
                            .accessibilityHint(tr("strength_gym_edit"))
                        }
                        .listRowBackground(Palette.surface)
                    }
                } header: {
                    Text(tr(unit == "lb" ? "strength_unit_lb_name" : "strength_unit_kg_name"))
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(Palette.page.ignoresSafeArea())
        .navigationTitle(tr("strength_gyms"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { adding = true } label: { Image(systemName: "plus") }
                    .accessibilityLabel(tr("strength_gym_add"))
                    .accessibilityIdentifier("gyms-add")
            }
        }
        .sheet(isPresented: $adding) {
            AddGymDialog(onClose: { adding = false }) { name, unit in
                adding = false
                onSaveGyms(gyms + [StrengthUI.newGym(unit: unit, name: name)])
            }
        }
    }
}

/// One gym's plates, bars and collar, each change saved as it is made. The name and collar weight save once
/// the lifter pauses typing, and when the page closes.
private struct GymEditPage: View {
    let initial: Gym
    let model: StrengthModel
    let onBack: () -> Void

    @State private var name: String
    @State private var collar: String
    @State private var counting: PlateRef?
    @State private var colouring: PlateRef?
    @State private var addingPlate = false
    @State private var addingBar = false
    @State private var deleting = false
    @State private var deleted = false

    init(initial gym: Gym, model: StrengthModel, onBack: @escaping () -> Void) {
        initial = gym
        self.model = model
        self.onBack = onBack
        _name = State(initialValue: gym.name ?? "")
        _collar = State(initialValue: StrengthUI.weightText(gym.collar))
    }

    private var gyms: [Gym] {
        StrengthUI.gyms(model.snapshot.document?.context.preferences ?? StrengthPreferences())
    }

    /// The gym as it is now, after the changes saved here.
    private var gym: Gym { gyms.first { $0.id == initial.id } ?? initial }

    var body: some View {
        let unit = gym.unit
        let kit = StrengthUI.gymKit(gym)
        Form {
            Section {
                TextField(text: $name, prompt: Text(verbatim: gymName(nameless))) { Text(tr("strength_gym_name")) }
                    .onChange(of: name) { _, new in if new.count > 60 { name = String(new.prefix(60)) } }
                    .accessibilityIdentifier("gym-name")
            } header: {
                Text(tr("strength_gym_name"))
            }
            Section {
                ForEach(gym.plates, id: \.weight) { plate in
                    HStack(spacing: 12) {
                        Button { colouring = PlateRef(plate: plate) } label: { PlateDisc(weight: plate.weight, kit: kit, size: 28) }
                            .buttonStyle(.borderless)
                            .accessibilityLabel(tr("strength_plate_colour"))
                        Button { counting = PlateRef(plate: plate) } label: {
                            Text(verbatim: "\(StrengthUI.weightText(plate.weight)) \(unit)  \(countText(plate.count))")
                                .foregroundStyle(Palette.text)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.borderless)
                        Button {
                            save { gym in gym.plates.removeAll { $0 == plate } }
                        } label: {
                            Image(systemName: "xmark").foregroundStyle(Palette.danger)
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel(tr("strength_plate_remove"))
                    }
                }
                AddRow(label: tr("strength_plate_add")) { addingPlate = true }
            } header: {
                Text(tr("strength_plates_available"))
            }
            Section {
                ForEach(gym.bars, id: \.self) { bar in
                    HStack {
                        Text(verbatim: StrengthUI.weightWith(bar, unit))
                            .frame(maxWidth: .infinity, alignment: .leading)
                        // A gym keeps one bar at least, and the bar it starts on goes only once another is picked.
                        Button {
                            save { gym in
                                let rest = gym.bars.filter { $0 != bar }
                                gym.bars = rest
                                if gym.bar == bar, let first = rest.first { gym.bar = first }
                            }
                        } label: {
                            Image(systemName: "xmark")
                                .foregroundStyle(gym.bars.count > 1 ? Palette.danger : Palette.textMuted)
                        }
                        .buttonStyle(.borderless)
                        .disabled(gym.bars.count <= 1)
                        .accessibilityLabel(tr("strength_bar_remove", "\(StrengthUI.weightText(bar)) \(unit)"))
                    }
                }
                AddRow(label: tr("strength_bar_add")) { addingBar = true }
            } header: {
                Text(tr("strength_bars"))
            }
            Section {
                Toggle(tr("strength_collars_on_bar"), isOn: Binding(
                    get: { gym.collarOn },
                    set: { on in save { $0.collarOn = on } }
                ))
                .tint(Palette.accent)
                .accessibilityIdentifier("gym-collars-on")
                HStack {
                    Text(tr("strength_collar_weight"))
                    TextField(tr("strength_collar_weight"), text: $collar)
                        .keyboardType(.decimalPad)
                        .multilineTextAlignment(.trailing)
                        .onChange(of: collar) { _, new in if new.count > 6 { collar = String(new.prefix(6)) } }
                        .accessibilityIdentifier("gym-collar-weight")
                    Text(verbatim: unit).foregroundStyle(Palette.textMuted)
                }
            } header: {
                Text(tr("strength_collars"))
            }
        }
        .scrollContentBackground(.hidden)
        .background(Palette.page.ignoresSafeArea())
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle(gymName(gym))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { deleting = true } label: { Image(systemName: "trash").foregroundStyle(Palette.danger) }
                    .accessibilityLabel(tr("strength_gym_delete"))
                    .accessibilityIdentifier("gym-delete")
            }
        }
        // Typing saves once the lifter pauses, not on every key.
        .task(id: "\(name)|\(collar)") {
            do {
                try await Task.sleep(for: .milliseconds(600))
                flush()
            } catch {}
        }
        .onDisappear { flush() }
        .sheet(item: $counting) { ref in
            let plate = ref.plate
            PlateCountDialog(title: StrengthUI.weightWith(plate.weight, unit), count: plate.count, onClose: {
                counting = nil
            }) { count in
                counting = nil
                save { gym in
                    gym.plates = gym.plates.map { existing in
                        guard existing.weight == plate.weight else { return existing }
                        var counted = existing
                        counted.count = count
                        return counted
                    }
                }
            }
        }
        .sheet(item: $colouring) { ref in
            let plate = ref.plate
            PlateColourDialog(plate: plate, kit: kit, onClose: { colouring = nil }) { color in
                colouring = nil
                save { gym in
                    gym.plates = gym.plates.map { existing in
                        guard existing.weight == plate.weight else { return existing }
                        var coloured = existing
                        coloured.color = color
                        return coloured
                    }
                }
            }
        }
        .sheet(isPresented: $addingPlate) {
            AddPlateDialog(unit: unit, onClose: { addingPlate = false }) { plate in
                addingPlate = false
                save { gym in
                    gym.plates = (gym.plates.filter { $0.weight != plate.weight } + [plate]).sorted { $0.weight > $1.weight }
                }
            }
        }
        .sheet(isPresented: $addingBar) {
            WeightDialog(title: tr("strength_bar_add"), unit: unit, onClose: { addingBar = false }) { bar in
                addingBar = false
                save { gym in gym.bars = Array(Set(gym.bars + [bar])).sorted(by: >) }
            }
        }
        .alert(tr("strength_gym_delete"), isPresented: $deleting) {
            if let remaining = StrengthUI.withoutGym(gyms, gym.id) {
                Button(tr("common_delete"), role: .destructive) {
                    deleted = true
                    StrengthUI.saveGyms(model, remaining)
                    onBack()
                }
                Button(tr("common_cancel"), role: .cancel) {}
            } else {
                Button(tr("done"), role: .cancel) {}
            }
        } message: {
            Text(verbatim: StrengthUI.withoutGym(gyms, gym.id) == nil ? tr("strength_gym_last") : gymName(gym))
        }
    }

    private var nameless: Gym {
        var copy = gym
        copy.name = nil
        return copy
    }

    /// Saves [edit] of the gym as it is now.
    private func save(_ edit: (inout Gym) -> Void) {
        let current = gyms
        var changed = current.first { $0.id == gym.id } ?? gym
        edit(&changed)
        StrengthUI.saveGyms(model, StrengthUI.withGym(current, changed))
    }

    /// The name and collar typed so far, saved when they differ from the gym's.
    private func flush() {
        let current = gyms
        guard !deleted, let latest = current.first(where: { $0.id == gym.id }) else { return }
        let weight = StrengthEntry.number(collar).flatMap { (0 ... 25).contains($0) ? $0 : nil }
        var changed = latest
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        changed.name = trimmed.isEmpty ? nil : trimmed
        changed.collar = weight ?? latest.collar
        if changed != latest { StrengthUI.saveGyms(model, StrengthUI.withGym(current, changed)) }
    }
}

private struct AddRow: View {
    let label: String
    let onClick: () -> Void

    var body: some View {
        Button(action: onClick) {
            Label(label, systemImage: "plus")
                .font(KondisFont.custom(14, .semibold))
                .foregroundStyle(Palette.accentText)
        }
    }
}

/// A small form in a sheet, with Cancel and an optional confirm button, for what Android asks in a dialog.
private struct FormDialog<Content: View>: View {
    let title: String
    var confirm: String?
    var canConfirm = true
    let onClose: () -> Void
    var onConfirm: () -> Void = {}
    @ViewBuilder let content: Content

    var body: some View {
        NavigationStack {
            Form { content }
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(tr("common_cancel"), action: onClose)
                    }
                    if let confirm {
                        ToolbarItem(placement: .confirmationAction) {
                            Button(confirm, action: onConfirm).disabled(!canConfirm)
                        }
                    }
                }
        }
        .presentationDetents([.medium])
    }
}

private struct CountFields: View {
    @Binding var unlimited: Bool
    @Binding var text: String

    var body: some View {
        if !unlimited {
            TextField(tr("strength_plate_count"), text: $text)
                .keyboardType(.numberPad)
                .onChange(of: text) { _, new in
                    let digits = String(new.filter(\.isNumber).prefix(2))
                    if digits != new { text = digits }
                }
                .accessibilityIdentifier("plate-count")
        }
        Toggle(tr("strength_plate_unlimited"), isOn: $unlimited)
            .tint(Palette.accent)
            .accessibilityIdentifier("plate-unlimited")
    }
}

/// How many of a plate a gym has, or no limit.
private struct PlateCountDialog: View {
    let title: String
    let onClose: () -> Void
    let onDone: (Int?) -> Void

    @State private var unlimited: Bool
    @State private var text: String

    init(title: String, count: Int?, onClose: @escaping () -> Void, onDone: @escaping (Int?) -> Void) {
        self.title = title
        self.onClose = onClose
        self.onDone = onDone
        _unlimited = State(initialValue: count == nil)
        _text = State(initialValue: count.map(String.init) ?? "")
    }

    var body: some View {
        let parsed = Int(text).flatMap { (0 ... 99).contains($0) ? $0 : nil }
        FormDialog(
            title: title,
            confirm: tr("done"),
            canConfirm: unlimited || parsed != nil,
            onClose: onClose,
            onConfirm: { onDone(unlimited ? nil : parsed) }
        ) {
            CountFields(unlimited: $unlimited, text: $text)
        }
    }
}

private struct WeightField: View {
    @Binding var value: String
    let unit: String

    var body: some View {
        HStack {
            TextField(tr(unit == "lb" ? "strength_weight_lb_label" : "strength_weight_kg_label"), text: $value)
                .keyboardType(.decimalPad)
                .onChange(of: value) { _, new in if new.count > 6 { value = String(new.prefix(6)) } }
                .accessibilityIdentifier("plate-weight")
            Text(verbatim: unit).foregroundStyle(Palette.textMuted)
        }
    }
}

private struct AddPlateDialog: View {
    let unit: String
    let onClose: () -> Void
    let onAdd: (GymPlate) -> Void

    @State private var weight = ""
    @State private var unlimited = true
    @State private var count = ""

    var body: some View {
        let parsedWeight = StrengthEntry.number(weight).flatMap { $0 > 0 && $0 <= 250 ? $0 : nil }
        let parsedCount = Int(count).flatMap { (0 ... 99).contains($0) ? $0 : nil }
        FormDialog(
            title: tr("strength_plate_add"),
            confirm: tr("strength_plate_add"),
            canConfirm: parsedWeight != nil && (unlimited || parsedCount != nil),
            onClose: onClose,
            onConfirm: {
                if let parsedWeight {
                    onAdd(StrengthUI.gymPlate(weight: parsedWeight, count: unlimited ? nil : parsedCount))
                }
            }
        ) {
            WeightField(value: $weight, unit: unit)
            CountFields(unlimited: $unlimited, text: $count)
        }
    }
}

private struct WeightDialog: View {
    let title: String
    let unit: String
    let onClose: () -> Void
    let onDone: (Double) -> Void

    @State private var weight = ""

    var body: some View {
        let parsed = StrengthEntry.number(weight).flatMap { $0 > 0 && $0 <= 100 ? $0 : nil }
        FormDialog(
            title: title,
            confirm: tr("done"),
            canConfirm: parsed != nil,
            onClose: onClose,
            onConfirm: { if let parsed { onDone(parsed) } }
        ) {
            WeightField(value: $weight, unit: unit)
        }
    }
}

/// A plate's colour: the usual one for its weight, or one of the palette.
private struct PlateColourDialog: View {
    let plate: GymPlate
    let kit: PlateKit
    let onClose: () -> Void
    let onPick: (String?) -> Void

    var body: some View {
        var plain = kit
        plain.plates = kit.plates.map { plate in
            var uncoloured = plate
            uncoloured.color = nil
            return uncoloured
        }
        return FormDialog(
            title: [tr("strength_plate_colour"), StrengthUI.weightWith(plate.weight, kit.unit)].joined(separator: " · "),
            onClose: onClose
        ) {
            Button { onPick(nil) } label: {
                HStack(spacing: 8) {
                    Image(systemName: plate.color == nil ? "largecircle.fill.circle" : "circle")
                        .foregroundStyle(plate.color == nil ? Palette.accentText : Palette.borderStrong)
                    PlateDisc(weight: plate.weight, kit: plain, size: 28)
                    Text(tr("strength_plate_colour_default")).foregroundStyle(Palette.text)
                }
            }
            .accessibilityAddTraits(plate.color == nil ? .isSelected : [])
            StrengthFlowLayout(horizontalSpacing: 10, verticalSpacing: 10) {
                ForEach(StrengthUI.platePalette, id: \.self) { colour in
                    let picked = plate.color?.caseInsensitiveCompare(colour) == .orderedSame
                    Button { onPick(colour) } label: {
                        Circle()
                            .fill(strengthColor(PlateStackGeometry.parseColour(colour) ?? 0x808080))
                            .overlay(
                                Circle().stroke(picked ? Palette.accentText : Palette.borderStrong, lineWidth: picked ? 3 : 1)
                            )
                            .frame(width: 40, height: 40)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(colour)
                    .accessibilityAddTraits(picked ? .isSelected : [])
                }
            }
            .padding(.vertical, 6)
        }
    }
}

private struct AddGymDialog: View {
    let onClose: () -> Void
    let onAdd: (String?, String) -> Void

    @State private var name = ""
    @State private var unit = "kg"

    var body: some View {
        FormDialog(
            title: tr("strength_gym_add"),
            confirm: tr("strength_gym_add"),
            onClose: onClose,
            onConfirm: {
                let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
                onAdd(trimmed.isEmpty ? nil : trimmed, unit)
            }
        ) {
            TextField(tr("strength_gym_name"), text: $name)
                .onChange(of: name) { _, new in if new.count > 60 { name = String(new.prefix(60)) } }
                .accessibilityIdentifier("gym-add-name")
            UnitChoice(unit: unit) { unit = $0 }
        }
    }
}
