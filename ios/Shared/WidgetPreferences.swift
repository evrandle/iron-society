import Foundation

enum WidgetPreferences {
    private static let group = "group.com.ironsociety.companion"
    private static let key = "showCompanionShortcut"

    static var enabled: Bool {
        get { UserDefaults(suiteName: group)?.bool(forKey: key) ?? false }
        set { UserDefaults(suiteName: group)?.set(newValue, forKey: key) }
    }
}
