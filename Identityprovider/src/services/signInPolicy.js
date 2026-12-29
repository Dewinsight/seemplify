import { interactionPolicy } from 'oidc-provider'

// Someone already signed in who opens an app their role does not include goes
// to the interaction page, which says who to ask. Without this check the
// provider fails at its consent step, because the account was refused.
const refused = new WeakSet()

export const markAppNotOpen = (ctx) => { if (ctx) refused.add(ctx) }

export const signInPolicy = interactionPolicy.base()
signInPolicy.get('login').checks.add(new interactionPolicy.Check(
  'app_not_open', 'This app is not open to the signed-in person', 'login_required',
  (ctx) => refused.has(ctx)
))
