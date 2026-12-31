import Image from 'next/image'
import { MapPin, ShieldCheck } from '@/components/SeemplifyIcons'
import { ProductStoryRail } from './MarketingMotion'
import styles from './MarketingVisualStories.module.css'

export function PeopleJourneyStory() {
  return (
    <section id="how-it-works" className={styles.journeySection} aria-labelledby="visual-journey-title">
      <div className="marketing-container">
        <div className={styles.heading}>
          <div>
            <h2 id="visual-journey-title">Add someone once. Use their details everywhere.</h2>
            <p>
              A candidate becomes a colleague, takes leave, gets paid and grows. Their details move with
              them, so nobody has to start again.
            </p>
          </div>
          <span><ShieldCheck size={17} aria-hidden="true" /> Example</span>
        </div>

        <div className={styles.journeyLayout}>
          <div className={styles.illustrationFrame}>
            <Image
              src="/images/seemplify-people-journey-illustration.webp"
              alt=""
              width={1536}
              height={784}
              sizes="(max-width: 900px) 100vw, 54vw"
            />
            <p aria-hidden="true">Interview / welcome / everyday work / payday</p>
          </div>
          <div className={styles.railWrap}>
            <ProductStoryRail />
          </div>
        </div>
      </div>
    </section>
  )
}

export function DistributedWorkIllustration() {
  return (
    <figure className={styles.distributedFigure}>
      <Image
        src="/images/seemplify-distributed-work-illustration.webp"
        alt="An office manager, a remote colleague and a field employee connected across three work settings"
        width={1536}
        height={784}
        sizes="(max-width: 900px) 100vw, 56vw"
      />
      <figcaption>
        <MapPin size={17} aria-hidden="true" />
        Office, remote and field teams can all work in one organisation.
      </figcaption>
    </figure>
  )
}
