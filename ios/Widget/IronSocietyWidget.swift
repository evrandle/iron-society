import SwiftUI
import WidgetKit

private struct Entry: TimelineEntry {
    let date: Date
    let showsLabel: Bool
}
private struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> Entry { Entry(date: .now, showsLabel: false) }
    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        completion(Entry(date: .now, showsLabel: !context.isPreview && WidgetPreferences.enabled))
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        completion(Timeline(entries: [Entry(date: .now, showsLabel: WidgetPreferences.enabled)], policy: .never))
    }
}

@main
struct IronSocietyWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "IronSocietyShortcut", provider: Provider()) { entry in
            VStack(spacing: 2) {
                Image(systemName: "shield")
                if entry.showsLabel { Text("Iron Society").font(.caption2) }
            }
            .containerBackground(.clear, for: .widget)
        }
        .configurationDisplayName("Iron Society")
        .description("An optional neutral shortcut. No training or member data is shown.")
        .supportedFamilies([.accessoryRectangular, .accessoryCircular])
    }
}
