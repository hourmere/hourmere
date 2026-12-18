[Notifications and background jobs](https://hourmere.com/docs/notifications).

Cloud keeps `FOLLOW_UP_HOST_NOTES_ENABLED=false`. Its separate
[workflow editor pilot](cloud-deployment.md#workflow-template-editor) permits
booker-only custom drafts and synthetic previews in approved spaces. Every
Cloud workflow delivery still uses built-in copy. No booking opt-in is added.
Self-hosted workflows retain their [existing host text policy](workflows.md#email-and-webhook-actions).

If the original inviter leaves or is removed from the team, their pending invitations are
no longer valid. Neither resend nor the expired-row replacement action can reuse them:
both refuse with `INVITER_IS_NO_LONGER_A_MEMBER_OF_THE_ORGANIZATION`.
Acceptance uses the same error code.
Native recipient invitation discovery omits these rows. They grant no signup exception:
an otherwise ineligible address receives no sign-in email and cannot create an account.
A current owner/admin must cancel any old pending invitation and send a fresh invitation
in their own name through the invite form.
The administrator list shows **No longer valid**, with derived `invalidReason: "inviter_left"`;
cancellation remains allowed. Demotion while the inviter remains a member leaves validity
unchanged. These checks do not rewrite the invitation's stored lifecycle.
