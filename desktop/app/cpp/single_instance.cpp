#include "single_instance.h"

#include <QtCore/QCryptographicHash>
#include <QtCore/QString>
#include <QtGui/QGuiApplication>
#include <QtGui/QWindow>
#include <QtNetwork/QLocalServer>
#include <QtNetwork/QLocalSocket>

#ifdef Q_OS_WIN
#include <windows.h>
#pragma comment(lib, "user32")
#endif

namespace {

constexpr int kAnswerTimeoutMs = 500;

// A local server name per user: a named pipe on Windows (machine-wide namespace), a
// socket in the temp folder elsewhere. The user name is hashed so it is always a safe
// name, whatever characters it has.
QString server_name(rust::Str key)
{
    QString user = qEnvironmentVariable("USERNAME");
    if (user.isEmpty())
        user = qEnvironmentVariable("USER");
    const QByteArray tag =
        QCryptographicHash::hash(user.toUtf8(), QCryptographicHash::Sha256).toHex().left(16);
    return QString::fromUtf8(key.data(), qsizetype(key.size())) + u'-' + QString::fromLatin1(tag);
}

// Brings the app's window(s) forward: restored if minimized (keeping maximized or full
// screen), raised and focused.
void bring_to_front()
{
    for (QWindow *window : QGuiApplication::topLevelWindows()) {
        if (!window->isVisible())
            continue;
        window->setWindowStates(window->windowStates() & ~Qt::WindowMinimized);
        window->raise();
        window->requestActivate();
    }
}

} // namespace

bool claim_single_instance(rust::Str key)
{
    const QString name = server_name(key);

    QLocalSocket probe;
    probe.connectToServer(name);
    if (probe.waitForConnected(kAnswerTimeoutMs)) {
#ifdef Q_OS_WIN
        // This process was just started by the user, so it may hand the foreground to the
        // running one; without this Windows only flashes its taskbar button.
        AllowSetForegroundWindow(ASFW_ANY);
#endif
        probe.write("raise\n");
        probe.waitForBytesWritten(kAnswerTimeoutMs);
        probe.disconnectFromServer();
        return false;
    }

    // Nobody answered. On Unix a crashed run can leave its socket file behind, which would
    // make listen() fail: clear it (a no-op on Windows).
    QLocalServer::removeServer(name);
    auto *server = new QLocalServer(qApp);
    server->setSocketOptions(QLocalServer::UserAccessOption);
    if (!server->listen(name)) {
        // Run anyway: one window that can't guard against a second is better than none.
        qWarning("single instance: cannot listen on %s: %s", qUtf8Printable(name),
                 qUtf8Printable(server->errorString()));
        return true;
    }
    QObject::connect(server, &QLocalServer::newConnection, server, [server] {
        while (QLocalSocket *client = server->nextPendingConnection()) {
            QObject::connect(client, &QLocalSocket::disconnected, client, &QObject::deleteLater);
            bring_to_front();
        }
    });
    return true;
}
