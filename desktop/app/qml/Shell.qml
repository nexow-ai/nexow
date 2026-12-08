import QtQuick
import QtQuick.Window
import QtWebEngine
import ai.nexow.desktop

// The desktop app's default mode: the real Nexow web app in a native window.
//
// What a browser tab gives the web app, this window gives it natively:
// - a persistent profile ("nexow"), so sign-in and local data survive restarts;
// - permissions (mic for Kwami, camera, screen capture for recordings, notifications,
//   clipboard) granted to the Nexow origin only, never to a page it navigated to;
// - links that ask for a new window open in the system browser;
// - signing in with a provider (Google, GitHub...) continues in the system browser;
// - downloads land in the Downloads folder; web notifications show as a toast.
//
// The page sees window.__NEXOW_DESKTOP__ (see src/shell.rs), so it knows it is inside
// the app (Settings stops offering the desktop download).
Window {
    id: window
    width: 1440
    height: 900
    minimumWidth: 800
    minimumHeight: 560
    visible: true
    // Short: a page title can be long (Wayland refuses titles over ~1265 characters).
    title: viewLoader.item && viewLoader.item.title ? viewLoader.item.title.slice(0, 120) : "Nexow"

    onClosing: console.info("window closing")

    ShellConfig {
        id: config
    }

    // Provider sign-in (Google, GitHub...) happens in the system browser: Google refuses
    // it inside embedded browsers. See src/auth.rs.
    DesktopAuth {
        id: auth
        onFinished: (url) => {
            if (viewLoader.item)
                viewLoader.item.url = url
            window.raise()
            window.requestActivate()
        }
        onFailed: (message) => toast.show(qsTr("Sign-in didn't finish: %1").arg(message))
    }

    WebEngineProfilePrototype {
        id: profilePrototype
        storageName: "nexow"
        persistentCookiesPolicy: WebEngineProfile.ForcePersistentCookies
        httpCacheType: WebEngineProfile.DiskHttpCache
    }

    // The permissions the app itself uses. Anything else (geolocation, mouse lock, local
    // fonts) is denied, as is every request from an origin other than the app's.
    readonly property var grantable: [
        WebEnginePermission.PermissionType.MediaAudioCapture,
        WebEnginePermission.PermissionType.MediaVideoCapture,
        WebEnginePermission.PermissionType.MediaAudioVideoCapture,
        WebEnginePermission.PermissionType.DesktopVideoCapture,
        WebEnginePermission.PermissionType.DesktopAudioVideoCapture,
        WebEnginePermission.PermissionType.Notifications,
        WebEnginePermission.PermissionType.ClipboardReadWrite
    ]

    function sameOrigin(url) {
        return String(url).replace(/\/+$/, "") === config.origin
    }

    // The view is created only once the window, and so the profile prototype, is
    // complete: instance() during the window's own creation handed WebEngineView a profile
    // that did not exist yet, and setProfile() crashed.
    Component.onCompleted: viewLoader.active = true

    function setUp(view) {
        // Present as the Chrome this window is built on. (Provider sign-in still goes
        // through the system browser, see DesktopAuth: Google spots embedded browsers by
        // more than the user agent.)
        const profile = view.profile
        profile.httpUserAgent = profile.httpUserAgent.replace(/ QtWebEngine\/\S+/, "")

        const marker = WebEngine.script()
        marker.name = "nexow-desktop-marker"
        marker.sourceCode = config.markerScript
        marker.injectionPoint = WebEngineScript.DocumentCreation
        marker.worldId = WebEngineScript.MainWorld
        marker.runsOnSubFrames = false
        profile.userScripts.insert(marker)

        view.url = config.url
    }

    Connections {
        target: viewLoader.item ? viewLoader.item.profile : null

        function onDownloadRequested(download) {
            download.accept()
            toast.show(qsTr("Downloading %1").arg(download.downloadFileName))
        }

        function onDownloadFinished(download) {
            toast.show(download.state === WebEngineDownloadRequest.DownloadCompleted
                ? qsTr("Saved %1 to %2").arg(download.downloadFileName).arg(download.downloadDirectory)
                : qsTr("Download failed: %1").arg(download.downloadFileName))
        }

        function onPresentNotification(notification) {
            notification.show()
            toast.show(notification.title + (notification.message ? " — " + notification.message : ""), notification)
            if (!window.active)
                window.alert(0)
        }
    }

    Loader {
        id: viewLoader
        anchors.fill: parent
        active: false
        sourceComponent: viewComponent
        onLoaded: window.setUp(item)
    }

    Component {
        id: viewComponent

    WebEngineView {
        id: view
        profile: profilePrototype.instance()
        settings.fullScreenSupportEnabled: true
        settings.screenCaptureEnabled: true
        settings.javascriptCanAccessClipboard: true
        settings.javascriptCanPaste: true

        onNewWindowRequested: (request) => Qt.openUrlExternally(request.requestedUrl)

        onNavigationRequested: (request) => {
            if (!request.isMainFrame)
                return
            const external = auth.begin(String(request.url), config.origin)
            if (external === "")
                return
            request.reject()
            Qt.openUrlExternally(external)
            toast.show(qsTr("Continue signing in in your browser"))
        }

        // The page's console, for diagnosing the app from a terminal (warnings and up).
        onJavaScriptConsoleMessage: (level, message, lineNumber, sourceID) => {
            if (level >= WebEngineView.WarningMessageLevel || Qt.application.arguments.indexOf("--verbose") !== -1)
                console.info("page: " + message)
        }

        // A page may ask to close its window (window.close()); the app window stays.
        onWindowCloseRequested: console.info("page asked to close the window; ignored")

        onRenderProcessTerminated: (status, exitCode) => {
            console.warn("renderer ended: status " + status + ", exit code " + exitCode)
        }

        onPermissionRequested: (permission) => {
            const allowed = window.sameOrigin(permission.origin)
                && window.grantable.indexOf(permission.permissionType) !== -1
            console.info("permission " + permission.permissionType + " for " + permission.origin
                + ": " + (allowed ? "granted" : "denied"))
            if (allowed)
                permission.grant()
            else
                permission.deny()
        }

        // Screen capture (screen recordings): the app records the whole screen, so pick
        // the primary one rather than show a picker.
        onDesktopMediaRequested: (request) => {
            if (window.sameOrigin(view.url) && request.screensModel.rowCount() > 0)
                request.selectScreen(request.screensModel.index(0, 0))
            else
                request.cancel()
        }

        onFullScreenRequested: (request) => {
            request.accept()
            if (request.toggleOn)
                window.showFullScreen()
            else
                window.showNormal()
        }
    }
    }

    // A short message at the bottom (downloads, web notifications). Clicking a
    // notification's toast clicks the notification, which focuses its page.
    Rectangle {
        id: toast
        property var notification: null

        function show(text, notification) {
            label.text = text
            toast.notification = notification || null
            toast.opacity = 1
            hideTimer.restart()
        }

        anchors.horizontalCenter: parent.horizontalCenter
        anchors.bottom: parent.bottom
        anchors.bottomMargin: 24
        width: Math.min(label.implicitWidth + 32, parent.width - 48)
        height: label.implicitHeight + 20
        radius: 10
        color: "#e6171717"
        opacity: 0
        visible: opacity > 0
        Behavior on opacity { NumberAnimation { duration: 180 } }

        Text {
            id: label
            anchors.centerIn: parent
            width: Math.min(implicitWidth, window.width - 80)
            color: "#ffffff"
            font.pixelSize: 13
            elide: Text.ElideRight
        }

        MouseArea {
            anchors.fill: parent
            onClicked: {
                if (toast.notification)
                    toast.notification.click()
                window.raise()
                window.requestActivate()
                toast.opacity = 0
            }
        }

        Timer {
            id: hideTimer
            interval: 6000
            onTriggered: toast.opacity = 0
        }
    }
}
