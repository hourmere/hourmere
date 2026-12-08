# Booking-link preview images

Sharing a listed personal or team event's booking page can show a 1200 × 630 PNG preview.
The server includes the image metadata in the HTML so preview crawlers can read it before
JavaScript runs.

## Public data boundary

The event-specific image can contain exactly these booking-page values:

- The saved event title.
- The saved default duration in minutes.
- The public host display name for a personal event, or the public team name for a team event.
- The owning space's optional public primary brand colour, after the normal public branding validation.

The template also has fixed Hourmere artwork. It uses no avatar or logo. Descriptions, internal
notes, email fields, attendees, booking answers, calendar data, conference links, private
location details, IDs and link credentials are outside the projection. The renderer receives
only the four allowed event values and makes no network requests.

Personal images require a valid, current public booking address and a saved, listed, active,
non-deleted event. Team images also require the normal public team event host eligibility and
scheduling-mode checks, including explicit round-robin activation. A hidden event still books
through its existing direct link and gets the generic image. Private, secret, unpublished,
inactive, deleted and missing targets all get the same generic Hourmere PNG, with the same
status, cache headers and validator. One-time booking links and routing continuation capabilities
are outside this surface. Routing does not publish an event or grant an image-specific exception
for a hidden target.

The configured public origin supplies the absolute image URL. Team home publication controls
the team directory separately from its directly bookable events. Clearing the organisation's
brand colour restores the default palette. The current instance and organisation settings offer
no white-label or attribution toggle.

## Requests and cache

The personal image is at `/api/og/event/{handle}/{slug}` and the team image is at
`/api/og/team/{teamSlug}/{slug}`. The server resolves current eligibility and display values
before serving a cached render or considering a conditional request. A matching
`If-None-Match` returns 304. Changes to the rendered content change the strong ETag.
After an address changes, an origin request to the former address gets the generic image
as soon as the old address ceases to resolve. HTTP caches may store the image and must
revalidate before reuse (`public, max-age=0, must-revalidate`). Messaging apps may retain
previews according to their own policies.

Personal and team image routes share three budgets per client IP per minute on each server
process. The endpoint accepts 600 requests and then returns 429 with `Retry-After`. Up to 120
requests can check event eligibility in the database. This includes cache hits and conditional
requests for a valid event address. Up to 60 requests can start a new custom render. Requests
that reuse a completed or in-progress render skip the render budget. When a lookup or render
budget is exhausted, the endpoint serves the generic PNG with a 200 response for ordinary requests.

The server runs up to two custom renders at once and returns 503 when a new render cannot get a
slot. Each custom render has a two-second deadline, retains the one-second Sharp timeout, and
uses at most seven truncation steps per text field. At the deadline the server switches to the
bundled generic PNG and caches that fallback for the same inputs for 15 seconds. An already
running native operation keeps its slot until it finishes. The server starts no further work
on the event image for that attempt. Shared font initialization may finish in the background.

中文：公开且已列出的个人或团队预约链接可显示 1200 × 630 预览。图片只使用已保存的活动标题、
默认时长、公开主持人或团队名称以及已公开的品牌主色，不使用头像、标志、邮箱、受邀人资料、
私人地点或链接凭证。隐藏、停用、删除、未公开及不存在的活动统一返回同一张 Hourmere 通用图。
一次性预约和分流续接链接不参与此功能。HTTP 缓存每次复用前须重新验证，服务器会检查当前活动状态。
聊天应用可能按其自身策略保留旧预览。

个人和团队图片路由在每个服务进程上共用每 IP 每分钟 600 次请求、120 次活动资格查询和 60 次新图片渲染的额度。
超过请求额度返回 429。超过查询或渲染额度时返回通用图。即使图片命中缓存，也要重新查询有效地址对应的活动状态。
自定义图片渲染总时限为两秒，Sharp 超时设置仍为一秒，每个文本字段最多尝试七次截断。达到总时限时改用内置通用图，
并针对同一组输入缓存该通用图 15 秒。

## Regenerate the generic preview

After changing the preview artwork or bundled fonts, run `npm run og:regenerate` from the
repository root and commit any changes to `apps/server/src/og-generic.png`. The renderer test
compares the PNG's dimensions and decoded RGBA pixels, independent of PNG compression.

中文：修改预览模板或内置字体后，在仓库根目录运行 `npm run og:regenerate`，并提交通用图的变更。
测试会比较 PNG 的尺寸和解码后的 RGBA 像素。
