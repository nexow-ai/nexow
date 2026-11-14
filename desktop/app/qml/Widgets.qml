import QtQuick
import QtQuick.Window
import QtWebEngine
import QtWebChannel
import ai.nexow.desktop

// Walking skeleton: one window, one view per widget. Each WebEngineView is a
// scene-graph item, so later native chrome (canvas, popovers, drag) can layer over and
// clip widgets. The first `visibleCount` widgets fill a grid; the rest sit off screen
// and, after `parkAfterMs`, are parked the way `offscreen` says (see main.rs).
Window {
    id: window
    width: config.count === 1 ? 960 : 1600
    height: config.count === 1 ? 640 : 1000
    visible: true
    title: "Nexow"

    LaunchConfig {
        id: config
    }

    readonly property int columns: config.count === 1 ? 1 : 5
    readonly property real cellWidth: width / columns
    readonly property real cellHeight: height / Math.max(1, Math.ceil(config.visibleCount / columns))

    Repeater {
        model: config.count

        delegate: Item {
            id: cell
            required property int index
            readonly property bool onScreen: index < config.visibleCount

            // Off screen = laid out beyond the window's right edge, still a live item.
            x: onScreen ? (index % window.columns) * window.cellWidth : window.width + 50
            y: onScreen ? Math.floor(index / window.columns) * window.cellHeight : 0
            width: window.cellWidth
            height: window.cellHeight

            WidgetHost {
                id: host
                index: cell.index
                WebChannel.id: "host"
            }

            WebChannel {
                id: channel
                registeredObjects: [host]
            }

            WebEngineView {
                id: view
                anchors.fill: parent
                webChannel: channel
                // The channel exists ONLY in the relay's isolated world (see web/relay.js).
                webChannelWorld: WebEngineScript.ApplicationWorld

                Component.onCompleted: {
                    const transport = WebEngine.script()
                    transport.name = "qwebchannel"
                    transport.sourceUrl = "qrc:///qtwebchannel/qwebchannel.js"
                    transport.injectionPoint = WebEngineScript.DocumentCreation
                    transport.worldId = WebEngineScript.ApplicationWorld
                    transport.runsOnSubFrames = false

                    const relay = WebEngine.script()
                    relay.name = "relay"
                    relay.sourceCode = host.relayScript
                    relay.injectionPoint = WebEngineScript.DocumentReady
                    relay.worldId = WebEngineScript.ApplicationWorld
                    relay.runsOnSubFrames = false

                    userScripts.insert([transport, relay])
                    // nexow://desktop/relay.html: one real, secure origin for every view
                    // (see cpp/relay_scheme.cpp), so the frame is a secure context, as on
                    // the web, and views can share a renderer with --shared-renderer.
                    url = host.relayUrl
                }
            }

            Timer {
                interval: config.parkAfterMs
                running: !cell.onScreen && config.offscreen !== "keep"
                onTriggered: {
                    // A page must be hidden before it can be frozen or discarded.
                    view.visible = false
                    if (config.offscreen === "freeze")
                        view.lifecycleState = WebEngineView.LifecycleState.Frozen
                    else if (config.offscreen === "discard")
                        view.lifecycleState = WebEngineView.LifecycleState.Discarded
                    console.info("parked widget " + cell.index + ": " + config.offscreen)
                }
            }
        }
    }
}
