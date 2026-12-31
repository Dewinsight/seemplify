import ThemedImage from '@/components/ThemedImage'
import type { CSSProperties } from 'react'
import type { ProductPageData, ProductVisualKind } from '@/app/products/product-data'
import styles from './ProductShowcase.module.css'

type ProductCapture = {
  src: string
  width: number
  height: number
  view: string
  description: string
  alt: string
}

const captures: Record<ProductVisualKind, ProductCapture> = {
  recruiter: {
    src: '/images/product-showcases/recruiter.png',
    width: 1982,
    height: 973,
    view: 'Job page',
    description: 'See a job’s applicants, stages and interviews together.',
    alt: 'Recruiter job workspace showing applicants, hiring pipeline, interviews and AI matching for an open role',
  },
  'core-hr': {
    src: '/images/product-showcases/core-hr-onboarding.png',
    width: 1500,
    height: 650,
    view: 'Start a transition',
    description: 'Start an onboarding, exit or retirement with its documents and tasks.',
    alt: 'People Transitions workflow for starting an onboarding, exit or retirement process',
  },
  leave: {
    src: '/images/product-showcases/leave-management.png',
    width: 830,
    height: 690,
    view: 'Leave request',
    description: 'Choose the dates and see how much leave is left.',
    alt: 'Leave Management request form with leave type, dates, reason and current balance',
  },
  performance: {
    src: '/images/product-showcases/performance-goal-setting-wide.png',
    width: 1200,
    height: 900,
    view: 'Set a goal',
    description: 'Write the goal, link it to a team goal and decide how you will measure it.',
    alt: 'Performance Management create goal workflow with alignment, objectives, weights and measurable key results',
  },
  time: {
    src: '/images/product-showcases/time-clock-in.png',
    width: 1215,
    height: 545,
    view: 'Clock in',
    description: 'Clock in and see today’s hours and this week’s timesheet.',
    alt: 'Time and Attendance employee workday showing the live timer, Clock in action and current timesheet',
  },
  payroll: {
    src: '/images/product-showcases/payroll.png',
    width: 1220,
    height: 865,
    view: 'Prepare a pay run',
    description: 'Choose the pay period and options before anyone reviews it.',
    alt: 'Payroll run preparation screen with pay period, currency and calculation options',
  },
  experience: {
    src: '/images/product-showcases/experience-survey-builder.png',
    width: 1672,
    height: 941,
    view: 'Survey builder',
    description: 'Write the questions and choose what people see next.',
    alt: 'Experience Management survey builder showing question structure, question editing and survey configuration',
  },
  learning: {
    src: '/images/product-showcases/learning-lesson.png',
    width: 1280,
    height: 775,
    view: 'Lesson and quiz',
    description: 'Work through each lesson, then check what you learned.',
    alt: 'Seemplify Learning lesson player showing course content, curriculum progress and quiz actions',
  },
}

/** The real product screenshot, its caption and the steps the app takes you through. */
export default function ProductShowcase({ product }: { product: ProductPageData }) {
  const capture = captures[product.visual]
  const imageRatio = `${capture.width} / ${capture.height}`

  return (
    <figure className={styles.showcase}>
      <div className={styles.frame}>
        <div className={styles.frameBar}>
          <strong>{product.name}</strong>
          <span>{capture.view}</span>
        </div>
        <div className={styles.viewport} style={{ '--capture-ratio': imageRatio } as CSSProperties}>
          <ThemedImage
            src={capture.src}
            alt={capture.alt}
            width={capture.width}
            height={capture.height}
            sizes="(max-width: 920px) 100vw, 52vw"
            priority
          />
        </div>
      </div>

      <figcaption>
        <strong>{capture.view}</strong>
        <span>{capture.description}</span>
      </figcaption>
      <ol className={styles.process} aria-label={`${product.name} process`}>
        {product.workflow.map((step, index) => (
          <li key={step.title}>
            <span>{String(index + 1).padStart(2, '0')}</span>
            <strong>{step.title}</strong>
          </li>
        ))}
      </ol>
    </figure>
  )
}
