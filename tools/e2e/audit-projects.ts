// Axe reports use the Playwright project viewport as part of their identity.
// The audit config and report gate share these declarations.
export const desktopAndMobileAuditProjects = [
  { name: 'desktop', use: { viewport: { width: 1280, height: 720 } } },
  {
    name: 'mobile',
    use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  },
]
