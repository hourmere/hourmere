export const ICLOUD_CALDAV_BOOTSTRAP = 'https://caldav.icloud.com/'

/** Match canonical URL origins, so HTTPS on port 443 is part of the allowlist. */
export const icloudShardOriginPattern = /^https:\/\/p[0-9]{1,3}-caldav\.icloud\.com$/
