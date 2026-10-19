// The Insert PC acceptable-use terms version. Bumping this re-prompts every user to
// accept again before they can launch (the launch route checks
// credit_accounts.vm_terms_version >= VM_TERMS_VERSION). The terms body itself is i18n
// copy under widget.pc.terms.* — this module is only the version constant, shared by the
// client picker and the server gate so they can never disagree.

export const VM_TERMS_VERSION = 1
