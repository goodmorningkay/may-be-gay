import styles from '@/components/editor/editor.module.css'
export default function Loading() {
    return (
        <main className={styles.entry}>
            <h1>Your private editor</h1>
            <p role="status">Opening the editor…</p>
        </main>
    )
}
