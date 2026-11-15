// The relay between ONE widget frame and the Rust host. The security seam.
//
// Runs as a WebEngine user script in an ISOLATED world (WebEngineScript.ApplicationWorld,
// main frame only), and the WebChannel is bound to that world. The widget's own code runs
// in the main world of an opaque-origin sandboxed iframe, so it can never reach
// `qt.webChannelTransport`, the WidgetHost object, or this script. That keeps the web
// model exactly: a widget reaches the host only by postMessage, and the host (Rust)
// checks every message against the contract.
//
// It shares the page's DOM, which is all it needs: it creates the frame with the same
// sandbox the web host uses, forwards the frame's messages to WidgetHost.receive, and
// posts WidgetHost's replies back from this (the parent) window, which is what the
// sandbox's `e.source === parent` check requires.
(function () {
  'use strict'
  new QWebChannel(qt.webChannelTransport, function (channel) {
    var host = channel.objects.host
    var frame = document.createElement('iframe')
    frame.setAttribute('sandbox', 'allow-scripts')
    frame.setAttribute('title', 'widget')

    // Listen before the frame exists: the sandbox posts 'ready' as soon as it loads.
    window.addEventListener('message', function (e) {
      if (e.source !== frame.contentWindow) return
      var json
      try {
        json = JSON.stringify(e.data)
      } catch (err) {
        return
      }
      if (typeof json === 'string') host.receive(json)
    })

    host.post.connect(function (json) {
      if (!frame.contentWindow) return
      var message
      try {
        message = JSON.parse(json)
      } catch (err) {
        return
      }
      frame.contentWindow.postMessage(message, '*')
    })

    frame.srcdoc = host.srcdoc
    document.body.appendChild(frame)
  })
})()
