#include "webengine_init.h"

#include <QtCore/QByteArray>
#include <QtGui/QGuiApplication>
#include <QtQuick/QQuickWindow>
#include <QtQuick/QSGRendererInterface>
#include <QtWebEngineQuick/qtwebenginequickglobal.h>

void initialize_web_engine()
{
#ifdef Q_OS_WIN
    // On Windows Qt Quick renders with Direct3D 11 by default, and the web view's frames,
    // handed over from Chromium's GPU process, then reach the window before they are
    // finished: while the app loads, the header and the widgets vanish and come back
    // frame to frame. Through OpenGL each frame arrives whole. QSG_RHI_BACKEND still
    // picks another backend, for diagnosing.
    if (qEnvironmentVariableIsEmpty("QSG_RHI_BACKEND"))
        QQuickWindow::setGraphicsApi(QSGRendererInterface::OpenGL);

    // OpenGL alone still lets parts of the page (the header, single widgets) blink out
    // while it updates: 448 partial flashes in 40 s on a Windows 11 / NVIDIA PC, against
    // 0 with Chromium compositing in software, which hands Qt each frame whole. Rasterizing
    // stays on the GPU. A gpu-compositing flag already in QTWEBENGINE_CHROMIUM_FLAGS wins,
    // for diagnosing.
    QByteArray flags = qgetenv("QTWEBENGINE_CHROMIUM_FLAGS");
    if (!flags.contains("gpu-compositing")) {
        flags = (flags + " --disable-gpu-compositing").trimmed();
        qputenv("QTWEBENGINE_CHROMIUM_FLAGS", flags);
    }
#endif
    QtWebEngineQuick::initialize();
}

void set_desktop_file_name(rust::Str name)
{
    QGuiApplication::setDesktopFileName(QString::fromUtf8(name.data(), qsizetype(name.size())));
}
