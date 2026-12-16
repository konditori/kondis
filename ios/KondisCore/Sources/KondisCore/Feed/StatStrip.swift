import Foundation

/// One figure of a [StatStrip]: a label on top and a formatted value such as "6.80 km" below.
public struct StatItem: Hashable, Sendable {
    public var label: String
    public var value: String

    public init(label: String, value: String) {
        self.label = label
        self.value = value
    }

    public init(_ label: String, _ value: String) {
        self.init(label: label, value: value)
    }
}

/// Splits "6.80 km" into "6.80" and "km", so the unit can be drawn smaller and muted. Values without a unit
/// come back whole, and so does a value whose last word holds a digit ("1 234").
public func splitUnit(_ value: String) -> (number: String, unit: String?) {
    guard let space = value.lastIndex(of: " ") else { return (value, nil) }
    let unitStart = value.index(after: space)
    guard space != value.startIndex, unitStart != value.endIndex else { return (value, nil) }
    let unit = String(value[unitStart...])
    if unit.contains(where: \.isNumber) { return (value, nil) }
    return (String(value[..<space]), unit)
}
