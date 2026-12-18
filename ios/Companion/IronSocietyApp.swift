import SwiftUI
import WidgetKit

@main
@MainActor
struct IronSocietyApp: App {
    @StateObject private var bridge = HealthBridge()
    @State private var server = ""
    @State private var code = ""
    @State private var widget = WidgetPreferences.enabled

    var body: some Scene {
        WindowGroup {
            NavigationStack {
                Form {
                    Section("Pair the companion") {
                        Text("In the web app, open Connections → Apple Health and create a one-time pairing code.")
                        TextField("HTTPS server, e.g. https://club.example", text: $server)
                            .textContentType(.URL).keyboardType(.URL).textInputAutocapitalization(.never)
                        SecureField("One-time pairing code", text: $code).textInputAutocapitalization(.never)
                        Button("Pair securely") {
                            let entered = code
                            code = ""
                            Task { await bridge.pair(server: server, code: entered) }
                        }.disabled(bridge.busy || server.isEmpty || code.isEmpty)
                        if bridge.paired {
                            Button("Unpair this iPhone", role: .destructive) {
                                bridge.unpair()
                                widget = false
                            }.disabled(bridge.busy)
                        }
                    }
                    Section("Apple Health") {
                        Text("Workouts only. Your choices in Apple Health control what this companion can read. It never writes Health data.")
                        Button("Choose workout permission") {
                            Task { await bridge.requestReadPermission() }
                        }.disabled(bridge.busy || !bridge.paired)
                        Button("Sync new workouts") {
                            Task { await bridge.sync() }
                        }.disabled(bridge.busy || !bridge.paired)
                        Text(bridge.status).foregroundStyle(.secondary)
                    }
                    Section("Lock screen privacy") {
                        Toggle("Show generic shortcut label", isOn: $widget)
                            .disabled(!bridge.paired)
                            .onChange(of: widget) { _, value in
                                WidgetPreferences.enabled = value
                                WidgetCenter.shared.reloadAllTimelines()
                            }
                        Text("The widget shows no workout results, member names, dates, pairing codes or club data.")
                    }
                }.navigationTitle("Iron Society")
            }
        }
    }
}
