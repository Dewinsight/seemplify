'use client'

import { ChevronDown, Menu, X } from '@/components/SeemplifyIcons'
import Image from 'next/image'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { appLogo, productHref, productList } from '@/app/products/product-list'
import { idpUrl } from '@/app/site-config'
import RequestDemoLink from '@/components/RequestDemoLink'
import SeemplifyLogo from '@/components/SeemplifyLogo'
import MarketingThemeToggle from '@/components/MarketingThemeToggle'

const navigation = [
  { href: '/#ai', label: 'AI' },
  { href: '/#how-it-works', label: 'How it works' },
  { href: '/pricing', label: 'Pricing' },
  { href: '/#faq', label: 'Questions' },
]

/** The desktop list of apps. Closes on Escape, on a click elsewhere, or when focus leaves it. */
function AppsMenu() {
  const [open, setOpen] = useState(false)
  const pathname = usePathname()
  const rootRef = useRef<HTMLLIElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    setOpen(false)
  }, [pathname])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      buttonRef.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <li
      ref={rootRef}
      className="marketing-header__navigation-item marketing-apps"
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className="marketing-header__navigation-link marketing-apps__button"
        aria-expanded={open}
        aria-controls="marketing-apps-menu"
        onClick={() => setOpen((value) => !value)}
      >
        Apps <ChevronDown aria-hidden="true" size={15} />
      </button>
      <div id="marketing-apps-menu" className="marketing-apps__menu" hidden={!open}>
        <ul>
          {productList.map((app) => (
            <li key={app.slug}>
              <Link href={productHref(app.slug)} onClick={() => setOpen(false)}>
                <Image src={appLogo(app.slug)} alt="" width={28} height={28} unoptimized />
                <strong>{app.name}</strong>
                <span>{app.description}</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </li>
  )
}

export default function MarketingHeader() {
  const pathname = usePathname()
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const menuButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    setIsMenuOpen(false)
  }, [pathname])

  useEffect(() => {
    if (!isMenuOpen) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setIsMenuOpen(false)
      menuButtonRef.current?.focus()
    }
    const desktopQuery = window.matchMedia('(min-width: 960px)')
    const handleDesktopChange = (event: MediaQueryListEvent) => {
      if (event.matches) setIsMenuOpen(false)
    }

    document.addEventListener('keydown', handleKeyDown)
    desktopQuery.addEventListener('change', handleDesktopChange)

    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      desktopQuery.removeEventListener('change', handleDesktopChange)
    }
  }, [isMenuOpen])

  const closeMenu = () => setIsMenuOpen(false)

  return (
    <header className="marketing-header">
      <div className="marketing-container marketing-header__inner">
        <Link href="/" className="marketing-header__brand" aria-label="Seemplify home">
          <SeemplifyLogo size="sm" animated={false} className="marketing-header__logo" />
        </Link>

        <nav className="marketing-header__navigation" aria-label="Primary navigation">
          <ul className="marketing-header__navigation-list">
            <AppsMenu />
            {navigation.map((item) => (
              <li key={item.href} className="marketing-header__navigation-item">
                <Link href={item.href} className="marketing-header__navigation-link">
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        <div className="marketing-header__actions">
          <MarketingThemeToggle />
          <Link
            href={idpUrl('/')}
            className="marketing-header__sign-in"
            data-track-cta="header-sign-in"
          >
            Sign in
          </Link>
          <RequestDemoLink className="marketing-header__demo">Request a demo</RequestDemoLink>
          <Link href={idpUrl('/signup')} className="marketing-header__trial" data-track-cta="header-start-free-trial">
            Start free trial
          </Link>
          <button
            ref={menuButtonRef}
            type="button"
            className="marketing-header__menu-toggle"
            aria-label={isMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={isMenuOpen}
            aria-controls="marketing-mobile-menu"
            onClick={() => setIsMenuOpen((open) => !open)}
          >
            {isMenuOpen ? (
              <X className="marketing-header__menu-icon" aria-hidden="true" />
            ) : (
              <Menu className="marketing-header__menu-icon" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      <nav
        id="marketing-mobile-menu"
        className="marketing-header__mobile-navigation"
        aria-label="Mobile navigation"
        data-open={isMenuOpen ? 'true' : 'false'}
        hidden={!isMenuOpen}
      >
        <div className="marketing-container marketing-header__mobile-inner">
          <p className="marketing-header__mobile-heading" id="mobile-apps-heading">Apps</p>
          <ul className="marketing-header__mobile-list" aria-labelledby="mobile-apps-heading">
            {productList.map((app) => (
              <li key={app.slug} className="marketing-header__mobile-item">
                <Link href={productHref(app.slug)} className="marketing-header__mobile-link" onClick={closeMenu}>
                  {app.name}
                </Link>
              </li>
            ))}
          </ul>
          <p className="marketing-header__mobile-heading" id="mobile-more-heading">More</p>
          <ul className="marketing-header__mobile-list" aria-labelledby="mobile-more-heading">
            {navigation.map((item) => (
              <li key={item.href} className="marketing-header__mobile-item">
                <Link
                  href={item.href}
                  className="marketing-header__mobile-link"
                  onClick={closeMenu}
                >
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
          <div className="marketing-header__mobile-actions">
            <Link
              href={idpUrl('/')}
              className="marketing-header__mobile-sign-in"
              data-track-cta="mobile-sign-in"
              onClick={closeMenu}
            >
              Sign in
            </Link>
            <RequestDemoLink className="marketing-header__mobile-demo">
              Request a demo
            </RequestDemoLink>
            <Link
              href={idpUrl('/signup')}
              className="marketing-header__mobile-trial"
              data-track-cta="mobile-start-free-trial"
              onClick={closeMenu}
            >
              Start free trial
            </Link>
          </div>
        </div>
      </nav>
    </header>
  )
}
