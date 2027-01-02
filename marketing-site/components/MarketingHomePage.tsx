import type { SeemplifyIcon } from '@/components/SeemplifyIcons'
import {
  ArrowRight,
  BrainCircuit,
  Check,
  KeyRound,
  MessageSquareText,
  Mic2,
  ScanSearch,
  ShieldCheck,
  Lightbulb,
} from '@/components/SeemplifyIcons'
import Image from 'next/image'
import Link from 'next/link'
import { appLogo, productHref, productList } from '@/app/products/product-list'
import { absoluteUrl, getSiteConfig, idpUrl } from '@/app/site-config'
import { homeFaqs } from '@/app/home-faqs'
import RequestDemoLink, { DemoEmailNote } from '@/components/RequestDemoLink'
import JsonLd from '@/components/JsonLd'
import MarketingFooter from '@/components/MarketingFooter'
import MarketingHeader from '@/components/MarketingHeader'
import { PageProgress, Reveal, SuiteHandoffGraphic } from '@/components/MarketingMotion'
import { PeopleJourneyStory } from '@/components/MarketingVisualStories'
import CapabilityBand from '@/components/sections/CapabilityBand'
import SuiteCard from '@/components/sections/SuiteCard'
import SuiteNumbers from '@/components/sections/SuiteNumbers'

const aiCapabilities: Array<{
  icon: SeemplifyIcon
  title: string
  description: string
  href?: string
}> = [
  {
    icon: ScanSearch,
    title: 'Read and match CVs',
    description: 'Turn a CV into a clear profile, then see how it fits the job and why.',
  },
  {
    icon: Lightbulb,
    title: 'Write job descriptions and questions',
    description: 'Start from a draft, then edit it before you use it.',
  },
  {
    icon: MessageSquareText,
    title: 'Ask about your jobs and candidates',
    description: 'Get an answer, then go straight to the person or job it is about.',
  },
  {
    icon: Mic2,
    title: 'Run a first interview',
    description: 'Candidates answer by voice or text. You read what they said and decide what happens next.',
    href: '/products/recruiter/ai-interview',
  },
]

function getHomeStructuredData(config: ReturnType<typeof getSiteConfig>, hostname: string) {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        name: config.name,
        url: config.url,
        logo: absoluteUrl(config.ogImage, hostname),
        email: config.contactEmail,
      },
      {
        '@type': 'WebSite',
        name: config.name,
        url: config.url,
        description: config.description,
      },
      {
        '@type': 'SoftwareApplication',
        name: config.name,
        applicationCategory: 'BusinessApplication',
        applicationSubCategory: 'HR software',
        operatingSystem: 'Web',
        url: config.url,
        description: config.description,
        featureList: [
          'Recruiting with help from AI',
          'Onboarding, exits and retirement',
          'Leave management',
          'Performance management',
          'Time and attendance',
          'Payroll',
          'Experience management',
          'Learning',
        ],
      },
      {
        '@type': 'FAQPage',
        mainEntity: homeFaqs.map((faq) => ({
          '@type': 'Question',
          name: faq.question,
          acceptedAnswer: { '@type': 'Answer', text: faq.answer },
        })),
      },
    ],
  }
}

function AiWorkflowGraphic() {
  const steps = [
    ['CV uploaded', 'Saved with the candidate'],
    ['Details read', 'Name, skills and experience'],
    ['Compared with the job', 'What fits and what is missing'],
    ['Ready for you', 'You check it and decide'],
  ]

  return (
    <div className="marketing-ai-flow" aria-label="CV analysis workflow">
      <div className="marketing-ai-flow__header">
        <div>
          <span>In Recruiter</span>
          <strong>From CV to a profile you can check</strong>
        </div>
        <ShieldCheck aria-hidden="true" size={20} />
      </div>
      <ol>
        {steps.map(([title, detail], index) => (
          <li key={title}>
            <span>{String(index + 1).padStart(2, '0')}</span>
            <div><strong>{title}</strong><small>{detail}</small></div>
            <Check aria-hidden="true" size={17} />
          </li>
        ))}
      </ol>
      <div className="marketing-ai-flow__runtime">
        <BrainCircuit aria-hidden="true" size={18} />
        <div>
          <strong>Use ChatGPT or your own AI</strong>
          <span>You choose which tasks can use it.</span>
        </div>
      </div>
    </div>
  )
}

export default function MarketingHomePage({ initialHostname }: { initialHostname: string }) {
  const config = getSiteConfig(initialHostname)
  const signupUrl = idpUrl('/signup', initialHostname)

  return (
    <div className="marketing-site marketing-site--people-first">
      <JsonLd data={getHomeStructuredData(config, initialHostname)} />
      <PageProgress />
      <MarketingHeader />

      <main>
        <section className="marketing-people-hero">
          <div className="marketing-container marketing-people-hero__layout">
            <div className="marketing-people-hero__copy">
              <p className="marketing-section-kicker"><span aria-hidden="true" /> HR software for growing teams</p>
              <h1>
                Hire, manage and pay your people{' '}
                <span className="marketing-people-hero__connected">in one place.</span>
              </h1>
              <p className="marketing-people-hero__lead">
                Fill jobs, welcome new starters, approve leave, track time, review performance and run payroll.
                Add each person once and every app knows who they are.
              </p>
              <div className="marketing-people-hero__actions">
                <Link href={signupUrl} className="marketing-button marketing-button--primary" data-track-cta="hero-start-free-trial">
                  Start your 30-day trial <ArrowRight aria-hidden="true" size={17} />
                </Link>
                <RequestDemoLink className="marketing-button marketing-button--secondary" trackingLabel="hero-book-demo">
                  Request a demo
                </RequestDemoLink>
              </div>
              <ul className="marketing-people-hero__trust" aria-label="Platform highlights">
                <li><KeyRound aria-hidden="true" size={16} /> One sign-in for every app</li>
                <li><BrainCircuit aria-hidden="true" size={16} /> AI only where you want it</li>
                <li><ShieldCheck aria-hidden="true" size={16} /> People make the decisions</li>
              </ul>
            </div>

            <figure className="marketing-people-hero__media">
              <Image
                src="/images/seemplify-people-operations-hero.png"
                alt="Five colleagues working together around a table, a laptop and a planning wall"
                width={1536}
                height={1024}
                priority
                sizes="(max-width: 920px) 100vw, 52vw"
              />
              <figcaption>
                <span><i aria-hidden="true" /> From hiring to payday</span>
                <strong>Everything about a person stays together.</strong>
              </figcaption>
            </figure>
          </div>
          <div className="marketing-container marketing-people-hero__handoff">
            <div className="marketing-people-hero__handoff-intro">
              <span>Add people once</span>
              <strong>Hire someone, and they are ready for every other app.</strong>
              <p>No typing the same details again for leave, time or payroll.</p>
            </div>
            <SuiteHandoffGraphic />
          </div>
        </section>

        <SuiteNumbers />
        <CapabilityBand />

        <section id="modules" className="marketing-section marketing-suite-section">
          <div className="marketing-container">
            <Reveal className="marketing-heading-row">
              <div>
                <h2>Everything you need, from hiring to payday.</h2>
                <p>Start with one app and add more when you are ready. They all use the same people, teams and roles.</p>
              </div>
              <Link href="#how-it-works" className="marketing-inline-link">See how the apps work together <ArrowRight aria-hidden="true" size={16} /></Link>
            </Reveal>
            <div className="marketing-suite-grid">
              {productList.map((app) => (
                <SuiteCard
                  key={app.name}
                  href={productHref(app.slug)}
                  name={app.name}
                  description={app.description}
                  status={'status' in app ? app.status : undefined}
                  icon={<Image src={appLogo(app.slug)} alt="" width={32} height={32} unoptimized />}
                />
              ))}
            </div>
          </div>
        </section>

        <section id="ai" className="marketing-section marketing-ai-section">
          <div className="marketing-container marketing-ai-section__layout">
            <div className="marketing-ai-section__copy">
              <p className="marketing-section-kicker">AI that helps, not decides</p>
              <h2>AI does the first draft. Your team decides.</h2>
              <p>
                Use ChatGPT or your organisation’s own AI. You choose which tasks can use it, and you can leave it off.
              </p>
              <div className="marketing-ai-capabilities">
                {aiCapabilities.map((capability) => {
                  const Icon = capability.icon
                  return (
                    <article key={capability.title}>
                      <Icon aria-hidden="true" size={20} />
                      <div>
                        <h3>{capability.title}</h3>
                        <p>{capability.description}</p>
                        {capability.href ? (
                          <Link href={capability.href} className="marketing-ai-capabilities__link">
                            See AI Interview <ArrowRight aria-hidden="true" size={15} />
                          </Link>
                        ) : null}
                      </div>
                    </article>
                  )
                })}
              </div>
            </div>
            <AiWorkflowGraphic />
          </div>

          <div className="marketing-container marketing-ai-interview-highlight">
            <div className="marketing-ai-interview-highlight__media">
              <Image
                src="/images/seemplify-ai-interview-candidate.webp"
                alt="A candidate speaking naturally during a remote structured interview"
                width={1536}
                height={1024}
                sizes="(max-width: 920px) 100vw, 52vw"
              />
              <div className="marketing-ai-interview-highlight__caption">
                <Mic2 aria-hidden="true" size={18} />
                <span>Voice or text, one clear question at a time</span>
              </div>
            </div>
            <div className="marketing-ai-interview-highlight__copy">
              <p className="marketing-section-kicker">AI Interview, part of Recruiter</p>
              <h3>Let candidates interview when it suits them.</h3>
              <p>
                Write your questions once and send a link. Every candidate gets the same questions, and you read their answers
                before you decide who to meet.
              </p>
              <ol>
                <li><span>01</span><strong>Prepare</strong><small>Your questions and time limits</small></li>
                <li><span>02</span><strong>Invite</strong><small>A link for each candidate</small></li>
                <li><span>03</span><strong>Review</strong><small>Their answers, then your decision</small></li>
              </ol>
              <Link href="/products/recruiter/ai-interview" className="marketing-button marketing-button--secondary">
                See how AI Interview works <ArrowRight aria-hidden="true" size={17} />
              </Link>
            </div>
          </div>
        </section>

        <PeopleJourneyStory />

        <section id="platform" className="marketing-section marketing-platform-story">
          <div className="marketing-container marketing-platform-story__layout">
            <div className="marketing-platform-story__image-wrap">
              <Image
                src="/images/seemplify-team-culture.png"
                alt="Colleagues laughing and building something together during a workplace break"
                width={1536}
                height={1024}
                sizes="(max-width: 920px) 100vw, 50vw"
              />
            </div>
            <div className="marketing-platform-story__copy">
              <p className="marketing-section-kicker">Built around people</p>
              <h2>Less admin. More time for people.</h2>
              <p>
                Seemplify keeps requests, approvals and records in order, so managers and employees can spend their time on
                the work and on each other.
              </p>
              <ul>
                <li><Check aria-hidden="true" size={17} /> One sign-in for every app you use</li>
                <li><Check aria-hidden="true" size={17} /> Each person sees only what their role allows</li>
                <li><Check aria-hidden="true" size={17} /> See who approved what, and when</li>
                <li><Check aria-hidden="true" size={17} /> Turn AI on or off for each task</li>
              </ul>
            </div>
          </div>
        </section>

        <section id="faq" className="marketing-section marketing-faq-section">
          <div className="marketing-container marketing-faq-section__layout">
            <div><h2>Questions people ask first.</h2><p>Can’t see yours? Request a demo and ask us.</p></div>
            <div className="marketing-faq-list">
              {homeFaqs.map((faq, index) => (
                <details key={faq.question} open={index === 0}>
                  <summary>{faq.question}<span aria-hidden="true">+</span></summary>
                  <p>{faq.answer}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section id="cta" className="marketing-final-cta">
          <div className="marketing-container marketing-final-cta__inner">
            <div><h2>See if Seemplify fits your team.</h2><p>Try it free for 30 days, or ask us to show you around.</p><DemoEmailNote /></div>
            <div>
              <Link href={signupUrl} className="marketing-button marketing-button--primary" data-track-cta="footer-start-free-trial">
                Start your 30-day trial <ArrowRight aria-hidden="true" size={17} />
              </Link>
              <RequestDemoLink className="marketing-button marketing-button--secondary" trackingLabel="footer-book-demo">Request a demo</RequestDemoLink>
            </div>
          </div>
        </section>
      </main>

      <MarketingFooter />
    </div>
  )
}
