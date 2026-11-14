#include "webengine_init.h"

#include <QtGui/QGuiApplication>
#include <QtWebEngineQuick/qtwebenginequickglobal.h>

void initialize_web_engine()
{
    QtWebEngineQuick::initialize();
}

void set_desktop_file_name(rust::Str name)
{
    QGuiApplication::setDesktopFileName(QString::fromUtf8(name.data(), qsizetype(name.size())));
}
