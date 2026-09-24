// App Links: the file Android fetches from this domain to decide whether the
// native app may open its links without asking.
//
// The Apple twin next door can ship its identifiers as defaults because they
// are public. This one cannot: it names the SHA-256 fingerprint of the RELEASE
// signing certificate, which lives in a keystore that is not in this repo.
//
// So it is configuration, and while it is unset this route answers 404 — the
// same answer as before the route existed, and the right one. Publishing a
// fingerprint that matches nothing would verify nothing while looking
// configured, which is worse than an honest absence: Android would simply
// refuse to open the app and nobody would know why.
//
// Set NUXT_MOBILE_APP_ANDROID_CERT_SHA256 to the colon-separated fingerprint
// from `keytool -list -v -keystore <upload.jks> -alias <alias>` (or from the
// Play Console's App signing page, which is the one that matters once Play App
// Signing re-signs the upload). Several, comma-separated, during a rotation.

/** Fingerprints look like AA:BB:…:FF — 32 hex pairs. Anything else is a typo. */
const FINGERPRINT = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/

export default defineEventHandler((event) => {
  const { mobileApp } = useRuntimeConfig()

  const fingerprints = mobileApp.androidCertSha256
    .split(',')
    .map((value: string) => value.trim().toUpperCase())
    .filter((value: string) => FINGERPRINT.test(value))

  if (!fingerprints.length) {
    throw createError({ statusCode: 404, statusMessage: 'No Android app association configured' })
  }

  setHeader(event, 'content-type', 'application/json')
  setHeader(event, 'cache-control', 'public, max-age=86400')

  return [
    {
      relation: [
        'delegate_permission/common.handle_all_urls',
        // Lets the app back Android's autofill for this site's credentials.
        'delegate_permission/common.get_login_creds'
      ],
      target: {
        namespace: 'android_app',
        package_name: mobileApp.androidPackage,
        sha256_cert_fingerprints: fingerprints
      }
    }
  ]
})
