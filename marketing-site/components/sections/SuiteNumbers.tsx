import { productList } from '@/app/products/product-list'
import styles from '../LandingEffects.module.css'

/** Three facts about Seemplify. */
export default function SuiteNumbers() {
  const items = [
    { value: productList.length, label: 'Apps', detail: 'Use one or all of them' },
    { value: 1, label: 'Sign-in', detail: 'The same account for every app' },
    { value: 7, label: 'Days free', detail: 'Try it before you pay' },
  ]

  return (
    <section className={styles.numbers} aria-label="Platform at a glance">
      <div className="marketing-container">
        <div className={styles.numbersGrid}>
          {items.map((item) => (
            <div key={item.label} className={styles.numbersCell}>
              <span className={styles.numbersValue}>{item.value}</span>
              <span className={styles.numbersLabel}>{item.label}</span>
              <span className={styles.numbersDetail}>{item.detail}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
