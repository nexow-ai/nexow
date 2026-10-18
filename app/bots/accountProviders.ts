// Relocated: the cloud-account allow-list now lives with the processor library
// (~/widgets/apps/processors) so that module stays a dependency-free leaf. This
// path is a re-export shim kept until the bots feature is removed.
export { CLOUD_ACCOUNT_PROVIDER_IDS, isCloudAccountProvider, type CloudAccountProvider } from '~/widgets/apps/processors'
