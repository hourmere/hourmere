export const branding = {
  'Reset to default': '恢复默认',
  'Reset clears the logo and colour when you save branding.':
    '保存品牌设置后，将清除标志和主色并恢复默认外观。',
  'Logos are converted to PNG, at most 512 pixels on the longest side and 64 KiB. Smaller images are not enlarged.':
    '标志会转换为 PNG，最长边不超过 512 像素，大小不超过 64 KiB。较小的图片不会放大。',
  'Booking page preview': '预约页预览',
  'Sample only. Changes apply after saving. Colours adjust in each theme for readable text and controls.':
    '此处仅为示例，保存后才会应用更改。颜色会随主题调整，以确保文字和控件清晰可读。',
  'Light preview': '浅色预览',
  'Dark preview': '深色预览',
  'Sample introduction call': '示例介绍通话',
  '30 minutes · Online meeting': '30 分钟 · 线上会议',
  'Choose a time that works for you.': '请选择适合你的时间。',
  'Button text contrast: {ratio}:1 (minimum 4.5:1).': '按钮文字对比度：{ratio}:1（最低 4.5:1）。',
  'Link contrast: {ratio}:1 (minimum 4.5:1).': '链接对比度：{ratio}:1（最低 4.5:1）。',
  'Displayed accent: {colour}': '显示的强调色：{colour}',
  'Loading logo preview…': '正在加载标志预览…',
  'Logo preview is unavailable.': '暂时无法预览标志。',
  'Saved brand logo': '已保存的品牌标志',
  'Booking page branding': '预约页面品牌设置',
  'Use this space’s logo and primary colour on booking pages, embeds and booking emails.':
    '在预约页面、嵌入式预约页面和预约邮件中使用此空间的标志和主色。',
  'Branding access has not been confirmed.': '尚未确认品牌设置权限。',
  'Only the personal owner or team owners and admins can manage branding.':
    '只有个人空间所有者、团队所有者和管理员可以管理品牌设置。',
  'Manage branding': '管理品牌设置',
  'Loading branding…': '正在加载品牌设置…',
  'Could not load branding.': '无法加载品牌设置。',
  'Enter a colour in #RRGGBB format, or leave it empty to clear it.':
    '请输入 #RRGGBB 格式的颜色，留空即可清除。',
  'Choose a PNG, JPEG or WebP image up to 512 KiB. SVG is not supported.':
    '请选择不超过 512 KiB 的 PNG、JPEG 或 WebP 图片。不支持 SVG。',
  'Choose a valid PNG, JPEG or WebP image up to 512 KiB and 2048 × 2048 pixels. SVG and animated images are not supported.':
    '请选择有效的 PNG、JPEG 或 WebP 图片，大小不超过 512 KiB，宽高均不超过 2048 像素。不支持 SVG 和动图。',
  'Edit branding': '编辑品牌设置',
  'Primary colour': '主色',
  'Brand logo': '品牌标志',
  'A logo is saved for this space.': '此空间已保存标志。',
  'Remove logo': '移除标志',
  'Save branding': '保存品牌设置',
  'Saved colour: {colour}. Button text: {text}. Contrast against white: {ratio}:1.':
    '已保存颜色：{colour}。按钮文字：{text}。与白色的对比度：{ratio}:1。',
  Black: '黑色',
  White: '白色',
  'Branding saved.': '品牌设置已保存。',
  'Saving…': '正在保存…',
  'Unsaved changes': '未保存的更改',
  // Branding.
  'Black or white button text is selected automatically for at least 4.5:1 contrast. Contrast against white (#FFFFFF) is reported separately.':
    '系统会自动选择黑色或白色按钮文字，确保对比度至少为 4.5:1。与白色（#FFFFFF）的对比度会单独显示。',
  // Organization embed origins.
  'Booking embeds': '嵌入预约页面',
  'Could not load embedding settings.': '无法加载嵌入设置。',
  'The instance limit for this space is {max}.': '此实例为该空间设置的来源上限为 {max} 个。',
  'Enter one approved origin per line, such as https://example.com. Saving replaces the entire list. An empty list blocks all embeds.':
    '每行输入一个已获批准的来源，例如 https://example.com。保存会替换整个列表。留空并保存即可禁止所有嵌入。',
  'Enter exact HTTPS origins without paths or wildcards. HTTP is allowed only on loopback addresses.':
    '请输入完整的 HTTPS 来源，不含路径或通配符。仅回环地址允许使用 HTTP。',
  'The list exceeds the limit for this space.': '列表中的来源数量超过了此空间的上限。',
  'This instance does not allow one or more of these origins. Check with the operator.':
    '此实例不允许其中的一个或多个来源。请向运维人员确认。',
  'Save origins': '保存来源',
  'Origins saved.': '来源已保存。',
  'No websites can embed bookings for this space. Owners and admins can review the list in Settings.':
    '目前没有网站可以嵌入此空间的预约页面。所有者和管理员可在设置中查看来源列表。',
} as const
