#include "webengine_init.h"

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
#endif
    QtWebEngineQuick::initialize();
}

void set_desktop_file_name(rust::Str name)
{
    QGuiApplication::setDesktopFileName(QString::fromUtf8(name.data(), qsizetype(name.size())));
}
