import {
  ArrowRight,
  FileUp,
  ScanSearch,
  UserRoundCheck,
} from '@/components/SeemplifyIcons'
import ThemedImage from '@/components/ThemedImage'
import Link from 'next/link'
import styles from './RecruiterWorkflowShowcase.module.css'

const workflow = [
  'Post the job',
  'Collect candidates',
  'Shortlist',
  'Interview',
  'Decision',
]

const views = [
  {
    eyebrow: 'Collect candidates',
    title: 'Get every CV into one place.',
    description:
      'Receive applications or add people yourself. Hiring a lot? Upload many CVs at once and watch each one turn into a candidate you can review.',
    detail: 'You can upload PDF, DOC and DOCX files.',
    image: '/images/product-showcases/recruiter-cv-upload.png',
    width: 1669,
    height: 980,
    alt: 'Recruiter bulk CV upload workspace with a large drag-and-drop area for candidate files',
    label: 'CV upload',
    crop: 'upload',
    Icon: FileUp,
  },
  {
    eyebrow: 'Shortlist',
    title: 'See who fits the job, and why.',
    description:
      'Open a job to see its applicants, stages and interviews. If you turn on AI matching, it suggests who fits and explains why. You check, then move people forward yourself.',
    detail: 'Everything about the job stays on one page.',
    image: '/images/product-showcases/recruiter.png',
    width: 1982,
    height: 973,
    alt: 'Recruiter job workspace showing applicants, hiring pipeline, interviews and AI matching for an open role',
    label: 'Job page',
    crop: 'full',
    Icon: ScanSearch,
  },
  {
    eyebrow: 'Interview',
    title: 'Give candidates a calm place to answer.',
    description:
      'Candidates answer one question at a time, by text or voice. Your team reads the answers before deciding what happens next.',
    detail: 'They can always see the time left and how many questions remain.',
    image: '/images/product-showcases/recruiter-candidate-interview.png',
    width: 1957,
    height: 926,
    alt: 'Candidate-facing AI Interview workspace showing question progress, interviewer messages and answer controls',
    label: 'AI Interview',
    crop: 'full',
    Icon: UserRoundCheck,
    href: '/products/recruiter/ai-interview',
  },
]

export default function RecruiterWorkflowShowcase() {
  return (
    <section className={styles.section} aria-labelledby="recruiter-workspace-story-title">
      <div className="marketing-container">
        <header className={styles.heading}>
          <div>
            <h2 id="recruiter-workspace-story-title">From open job to new hire.</h2>
          </div>
          <p>
            Post the job, collect candidates, shortlist, interview and record your decision.
          </p>
        </header>

        <ol className={styles.workflow} aria-label="Recruiter workflow">
          {workflow.map((step, index) => (
            <li key={step}>
              <span>{String(index + 1).padStart(2, '0')}</span>
              <strong>{step}</strong>
            </li>
          ))}
        </ol>

        <div className={styles.views}>
          {views.map(({ Icon, ...view }, index) => (
            <article className={styles.view} key={view.eyebrow}>
              <div className={styles.copy}>
                <div className={styles.viewNumber}>{String(index + 1).padStart(2, '0')}</div>
                <span className={styles.eyebrow}><Icon aria-hidden="true" size={17} /> {view.eyebrow}</span>
                <h3>{view.title}</h3>
                <p>{view.description}</p>
                <div className={styles.detail}>{view.detail}</div>
                {view.href ? (
                  <Link href={view.href}>See AI Interview <ArrowRight aria-hidden="true" size={17} /></Link>
                ) : null}
              </div>

              <figure className={styles.capture} data-capture={view.crop}>
                <div className={styles.captureBar}>
                  <strong>Recruiter</strong>
                  <span>{view.label}</span>
                </div>
                <ThemedImage
                  src={view.image}
                  alt={view.alt}
                  width={view.width}
                  height={view.height}
                  sizes="(max-width: 900px) 100vw, 58vw"
                />
              </figure>
            </article>
          ))}
        </div>
      </div>
    </section>
  )
}
