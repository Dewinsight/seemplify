import type { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'
import {
  ArrowRight,
  Check,
  Clock3,
  FileText,
  MessageSquareText,
  Mic2,
  ShieldCheck,
  Lightbulb,
  UserRoundCheck,
} from '@/components/SeemplifyIcons'
import { absoluteUrl, idpUrl, siteConfig } from '@/app/site-config'
import RequestDemoLink, { DemoEmailNote } from '@/components/RequestDemoLink'
import JsonLd from '@/components/JsonLd'
import MarketingPageShell from '@/components/MarketingPageShell'
import styles from './page.module.css'

const canonical = '/products/recruiter/ai-interview'
const summary =
  'Send every candidate the same first interview. They answer by voice or text when it suits them, and you read their answers before you decide.'

export const metadata: Metadata = {
  title: 'AI Interview: first interviews that fit everyone’s day',
  description: summary,
  alternates: { canonical },
  openGraph: {
    title: `AI Interview | ${siteConfig.name} Recruiter`,
    description: summary,
    type: 'website',
    url: absoluteUrl(canonical),
    siteName: siteConfig.name,
    images: [{
      url: '/images/seemplify-ai-interview-candidate.webp',
      width: 1536,
      height: 1024,
      alt: 'A candidate taking part in a structured remote interview',
    }],
  },
  twitter: {
    card: 'summary_large_image',
    title: `AI Interview | ${siteConfig.name} Recruiter`,
    description: summary,
    images: ['/images/seemplify-ai-interview-candidate.webp'],
  },
}

const journey = [
  {
    icon: Lightbulb,
    title: 'Write the questions',
    description: 'Write your own or start from a draft. Choose the time limits and whether candidates can speak or type.',
  },
  {
    icon: ShieldCheck,
    title: 'Invite the candidate',
    description: 'Send each candidate their own link and the dates it works between.',
  },
  {
    icon: Mic2,
    title: 'Let them answer',
    description: 'They see one question at a time and can ask what it means before they answer.',
  },
  {
    icon: FileText,
    title: 'Read and decide',
    description: 'Read their answers and the suggested score for each question, then choose who to meet.',
  },
]

const structuredData = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'SoftwareApplication',
      name: `${siteConfig.name} Recruiter AI Interview`,
      applicationCategory: 'BusinessApplication',
      operatingSystem: 'Web',
      url: absoluteUrl(canonical),
      description: summary,
      featureList: journey.map((step) => step.title),
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: siteConfig.url },
        { '@type': 'ListItem', position: 2, name: 'Recruiter', item: absoluteUrl('/products/recruiter') },
        { '@type': 'ListItem', position: 3, name: 'AI Interview', item: absoluteUrl(canonical) },
      ],
    },
  ],
}

function InterviewReviewVisual() {
  return (
    <div className={styles.reviewVisual} role="img" aria-label="Example of a recruiter reading a candidate’s answers before deciding">
      <div className={styles.reviewHeader}>
        <div><span>Candidate interview</span><strong>Answers ready to read</strong></div>
        <span>You decide</span>
      </div>
      <div className={styles.reviewBody}>
        <div className={styles.transcript}>
          <span>Question 04 of 06</span>
          <p>Tell us how you brought a delayed project back on track.</p>
          <div><span aria-hidden="true" /><span aria-hidden="true" /><span aria-hidden="true" /></div>
          <small>Saved with the candidate</small>
        </div>
        <div className={styles.reviewNotes}>
          <div><Check aria-hidden="true" size={16} /><span>Each score shows the answer behind it</span></div>
          <div><Check aria-hidden="true" size={16} /><span>Strengths and concerns listed</span></div>
          <div><UserRoundCheck aria-hidden="true" size={16} /><span>You choose the next step</span></div>
        </div>
      </div>
    </div>
  )
}

export default function AiInterviewPage() {
  return (
    <MarketingPageShell>
      <JsonLd data={structuredData} />
      <article className={styles.page}>
        <div className="marketing-container">
          <nav className={styles.breadcrumbs} aria-label="Breadcrumb">
            <ol>
              <li><Link href="/">Home</Link></li>
              <li><Link href="/products/recruiter">Recruiter</Link></li>
              <li><span aria-current="page">AI Interview</span></li>
            </ol>
          </nav>

          <header className={styles.hero}>
            <div className={styles.heroCopy}>
              <div className={styles.eyebrow}><Mic2 aria-hidden="true" size={19} /><span>Recruiter · AI Interview</span></div>
              <h1>A fair first interview, whenever it suits the candidate.</h1>
              <p className={styles.heroLead}>
                Write your questions once. Every candidate gets the same ones and answers by voice or text.
                You read what they said and decide who to meet.
              </p>
              <div className={styles.heroActions}>
                <Link href={idpUrl('/signup')} className="marketing-button marketing-button--primary" data-track-cta="ai-interview-start-trial">
                  Start your 30-day trial <ArrowRight aria-hidden="true" size={17} />
                </Link>
                <RequestDemoLink className="marketing-button marketing-button--secondary" trackingLabel="ai-interview-book-demo">
                  Request a demo
                </RequestDemoLink>
              </div>
              <p className={styles.humanBoundary}><ShieldCheck aria-hidden="true" size={17} /> AI suggests scores. Your team makes the decision.</p>
            </div>
            <div className={styles.heroMedia}>
              <Image
                src="/images/seemplify-ai-interview-candidate.webp"
                alt="A candidate speaking naturally during a remote structured interview"
                width={1536}
                height={1024}
                priority
                sizes="(max-width: 980px) 100vw, 54vw"
              />
              <div className={styles.mediaNote}><Mic2 aria-hidden="true" size={18} /><span>Voice or text</span><small>One question at a time</small></div>
            </div>
          </header>
        </div>

        <section className={styles.storySection} aria-labelledby="interview-journey-title">
          <div className="marketing-container">
            <div className={styles.sectionHeading}>
              <h2 id="interview-journey-title">How it works</h2>
              <span>Four steps, from your questions to your decision.</span>
            </div>
            <ol className={styles.journey}>
              {journey.map((step, index) => {
                const Icon = step.icon
                return (
                  <li key={step.title}>
                    <div className={styles.stepNumber}>{String(index + 1).padStart(2, '0')}</div>
                    <Icon aria-hidden="true" size={22} />
                    <h3>{step.title}</h3>
                    <p>{step.description}</p>
                  </li>
                )
              })}
            </ol>
          </div>
        </section>

        <section className={styles.candidateSection} aria-labelledby="candidate-experience-title">
          <div className={`marketing-container ${styles.candidateLayout}`}>
            <div className={styles.candidateCopy}>
              <h2 id="candidate-experience-title">Easy for candidates.</h2>
              <p>
                They open a link in their browser, read a short welcome and answer one question at a time.
                There is no app to learn.
              </p>
              <ul>
                <li><MessageSquareText aria-hidden="true" size={18} /><span><strong>One question at a time</strong>, and they can see how many are left.</span></li>
                <li><Mic2 aria-hidden="true" size={18} /><span><strong>Voice or text</strong>, whichever you allow.</span></li>
                <li><Clock3 aria-hidden="true" size={18} /><span><strong>Clear time limits</strong> for each question and the whole interview.</span></li>
              </ul>
            </div>
            <div className={styles.conversation} aria-label="Example of a candidate interview">
              <div className={styles.conversationTop}><span>Interview in progress</span><strong>03 / 06</strong></div>
              <div className={styles.question}>
                <small>Interview question</small>
                <p>How do you build trust when you join a team that is already under pressure?</p>
              </div>
              <div className={styles.answer}>
                <div><Mic2 aria-hidden="true" size={18} /><strong>Your response</strong></div>
                <span className={styles.voiceLine} aria-hidden="true"><i /><i /><i /><i /><i /><i /><i /><i /><i /></span>
                <small>You can ask what the question means first.</small>
              </div>
            </div>
          </div>
        </section>

        <section className={styles.reviewSection} aria-labelledby="review-evidence-title">
          <div className={`marketing-container ${styles.reviewLayout}`}>
            <div className={styles.reviewCopy}>
              <h2 id="review-evidence-title">Read the answers, not just a score.</h2>
              <p>
                You get the full answers, the time taken, a suggested score for each question, and strengths and concerns to
                look into. Everything stays with the candidate and the job.
              </p>
              <Link href="/products/recruiter">See Recruiter <ArrowRight aria-hidden="true" size={17} /></Link>
            </div>
            <InterviewReviewVisual />
          </div>
        </section>

        <section className={styles.controlSection} aria-labelledby="ai-interview-controls-title">
          <div className="marketing-container">
            <div className={styles.sectionHeading}>
              <h2 id="ai-interview-controls-title">Fair to candidates, and in your control.</h2>
            </div>
            <div className={styles.controlGrid}>
              <article><h3>Tell candidates it is AI</h3><p>Make sure people know an AI is asking the questions, and how the interview works, before they start.</p></article>
              <article><h3>People decide</h3><p>Scores and summaries are suggestions. Someone on your team checks the answers and makes the decision.</p></article>
              <article><h3>Activity is not proof</h3><p>Notes about what happened during the interview do not prove who someone is or whether they are right for the job.</p></article>
              <article><h3>You set the rules</h3><p>You choose the questions, time limits, voice options and dates.</p></article>
            </div>
          </div>
        </section>

        <section className={styles.cta}>
          <div className={`marketing-container ${styles.ctaInner}`}>
            <div><h2>See AI Interview with your own questions.</h2><DemoEmailNote /></div>
            <div>
              <RequestDemoLink className="marketing-button marketing-button--primary" trackingLabel="ai-interview-footer-demo">Request a demo</RequestDemoLink>
              <Link href="/products/recruiter" className="marketing-button marketing-button--secondary">See Recruiter</Link>
            </div>
          </div>
        </section>
      </article>
    </MarketingPageShell>
  )
}
