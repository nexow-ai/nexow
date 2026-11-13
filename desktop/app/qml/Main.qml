import QtQuick
import QtQuick.Window
import QtWebEngine
import QtWebChannel
import ai.nexow.desktop

// Walking skeleton: one window, one widget. The WebEngineView is a scene-graph item,
// so later native chrome (canvas, popovers, drag) can layer over and clip widgets.
Window {
    id: window
    width: 960
    height: 640
    visible: true
    title: "Nexow"

    WidgetHost {
        id: host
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
            // An https base URL makes the relay page (and so the frame) a secure
            // context, as the web app is. Nothing is fetched from it.
            loadHtml(host.relayHtml, "https://desktop.nexow.invalid/")
        }
    }
}
