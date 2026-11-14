#include "relay_scheme.h"

#include <QtCore/QBuffer>
#include <QtCore/QByteArray>
#include <QtWebEngineCore/QWebEngineUrlRequestJob>
#include <QtWebEngineCore/QWebEngineUrlScheme>
#include <QtWebEngineCore/QWebEngineUrlSchemeHandler>
#include <QtWebEngineQuick/QQuickWebEngineProfile>

namespace {

constexpr char kScheme[] = "nexow";
constexpr char kRelayPath[] = "/relay.html";

// Answers nexow://desktop/relay.html with the relay page; anything else is not found
// (widgets reach the host only through the bridge, never by fetching from it).
class RelayHandler final : public QWebEngineUrlSchemeHandler {
public:
    RelayHandler(QByteArray html, QObject *parent)
        : QWebEngineUrlSchemeHandler(parent), m_html(std::move(html)) {}

    void requestStarted(QWebEngineUrlRequestJob *job) override
    {
        if (job->requestUrl().path() != QLatin1StringView(kRelayPath)) {
            job->fail(QWebEngineUrlRequestJob::UrlNotFound);
            return;
        }
        auto *body = new QBuffer(job);
        body->setData(m_html);
        body->open(QIODevice::ReadOnly);
        job->reply(QByteArrayLiteral("text/html"), body);
    }

private:
    QByteArray m_html;
};

} // namespace

void register_relay_scheme()
{
    QWebEngineUrlScheme scheme(kScheme);
    scheme.setSyntax(QWebEngineUrlScheme::Syntax::Host);
    // Secure, so the relay page and its widget frames are secure contexts, as on the web.
    scheme.setFlags(QWebEngineUrlScheme::SecureScheme);
    QWebEngineUrlScheme::registerScheme(scheme);
}

void install_relay_handler(rust::Str html)
{
    QQuickWebEngineProfile *profile = QQuickWebEngineProfile::defaultProfile();
    profile->installUrlSchemeHandler(
        kScheme, new RelayHandler(QByteArray(html.data(), qsizetype(html.size())), profile));
}
