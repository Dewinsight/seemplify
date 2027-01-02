import Link from 'next/link'
import { productHref, productList } from '@/app/products/product-list'
import { idpUrl, siteConfig } from '@/app/site-config'
import SeemplifyLogo from '@/components/SeemplifyLogo'
import MarketingPrivacyChoices from '@/components/MarketingPrivacyChoices'

const aboutLinks = [
  { href: '/#how-it-works', label: 'How it works' },
  { href: '/#ai', label: 'AI in Seemplify' },
  { href: '/#platform', label: 'Roles and approvals' },
  { href: '/pricing', label: 'Pricing' },
  { href: '/#faq', label: 'Questions' },
]

export default function MarketingFooter() {
  return (
    <footer className="marketing-footer">
      <div className="marketing-container marketing-footer__inner">
        <div className="marketing-footer__brand-column">
          <Link href="/" className="marketing-footer__brand" aria-label="Seemplify home">
            <SeemplifyLogo size="sm" animated={false} className="marketing-footer__logo" />
          </Link>
          <p className="marketing-footer__statement">
            Hire, manage and pay your people in one place.
          </p>
          <Link
            href={idpUrl('/')}
            className="marketing-footer__sign-in"
            data-track-cta="footer-sign-in"
          >
            Sign in to Seemplify
          </Link>
          <Link
            href={idpUrl('/signup')}
            className="marketing-footer__sign-in"
            data-track-cta="footer-start-free-trial-link"
          >
            Start free trial
          </Link>
        </div>

        <nav className="marketing-footer__navigation" aria-label="Footer navigation">
          <div className="marketing-footer__link-group">
            <h2 className="marketing-footer__link-heading">Apps</h2>
            <ul className="marketing-footer__link-list">
              {productList.map((app) => (
                <li key={app.slug}>
                  <Link href={productHref(app.slug)} className="marketing-footer__link">
                    {app.name}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <div className="marketing-footer__link-group">
            <h2 className="marketing-footer__link-heading">About</h2>
            <ul className="marketing-footer__link-list">
              {aboutLinks.map((item) => (
                <li key={item.href}>
                  <Link href={item.href} className="marketing-footer__link">
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <div className="marketing-footer__link-group">
            <h2 className="marketing-footer__link-heading">Company</h2>
            <ul className="marketing-footer__link-list">
              <li>
                <Link href="/privacy-policy" className="marketing-footer__link">
                  Privacy
                </Link>
              </li>
              <li>
                <Link href="/terms" className="marketing-footer__link">
                  Terms
                </Link>
              </li>
              <li>
                <MarketingPrivacyChoices />
              </li>
              <li>
                <a href={`mailto:${siteConfig.contactEmail}`} className="marketing-footer__link">
                  Email us
                </a>
              </li>
            </ul>
          </div>
        </nav>
      </div>

      <div className="marketing-container marketing-footer__legal-row">
        <p className="marketing-footer__copyright">
          &copy; {new Date().getFullYear()} Seemplify. All rights reserved.
        </p>
        <p className="marketing-footer__tagline">People work, connected.</p>
      </div>
    </footer>
  )
}
