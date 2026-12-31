'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '../../utils/supabase/client'
import styles from '../login/login.module.css'

/* Set a new password. Reached two ways, both signed in:
   - from "Forgot password?" on the login page: the reset email signs the person in and lands here;
   - from "Change password" in the menu under their name.
   proxy.js keeps signed-out visitors on /login. */

const MIN_LENGTH = 8

export default function ResetPasswordPage() {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [checking, setChecking] = useState(true)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    let active = true
    createClient()
      .auth.getUser()
      .then(({ data }) => {
        if (!active) return
        setEmail(data?.user?.email || '')
        setChecking(false)
      })
    return () => {
      active = false
    }
  }, [])

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    if (password.length < MIN_LENGTH) {
      setError(`Use at least ${MIN_LENGTH} characters.`)
      return
    }
    if (password !== confirm) {
      setError('The two passwords do not match.')
      return
    }

    setSaving(true)
    try {
      const { error: updateError } = await createClient().auth.updateUser({ password })
      if (updateError) {
        const message = updateError.message || ''
        if (/different from the old/i.test(message)) setError('Choose a password you have not used before.')
        else if (/weak|characters|password should/i.test(message)) setError('This password is too weak. Try a longer one.')
        else if (/reauth|session|expired|jwt/i.test(message)) setError('Your sign-in has expired. Log out, sign in again and retry.')
        else setError('Could not change the password. Please try again.')
        return
      }
      setDone(true)
    } catch {
      setError('Something went wrong. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <main className={styles.page}>
      <div className={`${styles.card} ${styles.singleCard}`}>
        <section className={`${styles.formSide} ${styles.singleSide}`} aria-labelledby="reset-title">
          <div className={styles.formWrap}>
            <h1 id="reset-title" className={styles.title}>
              {done ? 'Password changed' : 'Set a new password'}
            </h1>
            <p className={styles.subtitle}>
              {done
                ? 'Use your new password the next time you sign in.'
                : checking
                  ? 'Checking your sign-in…'
                  : email
                    ? `For ${email}.`
                    : 'Choose a new password for your account.'}
            </p>

            {done ? (
              <div className={styles.form}>
                <button type="button" className={styles.submit} onClick={() => router.replace('/')}>
                  Continue to the CRM
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className={styles.form} noValidate>
                <div className={styles.field}>
                  <label htmlFor="new-password" className={styles.label}>
                    New password
                  </label>
                  <input
                    id="new-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={password}
                    onChange={(event) => {
                      setPassword(event.target.value)
                      setError('')
                    }}
                    className={styles.input}
                    placeholder={`At least ${MIN_LENGTH} characters`}
                    autoFocus
                  />
                </div>

                <div className={styles.field}>
                  <label htmlFor="confirm-password" className={styles.label}>
                    Type it again
                  </label>
                  <input
                    id="confirm-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirm}
                    onChange={(event) => {
                      setConfirm(event.target.value)
                      setError('')
                    }}
                    className={styles.input}
                  />
                </div>

                <label className={styles.showRow}>
                  <input type="checkbox" checked={showPassword} onChange={(event) => setShowPassword(event.target.checked)} />
                  Show passwords
                </label>

                {error && (
                  <p role="alert" className={styles.alert}>
                    <span>{error}</span>
                  </p>
                )}

                <button type="submit" disabled={saving || checking} className={styles.submit}>
                  {saving && <span className={styles.spinner} aria-hidden="true" />}
                  {saving ? 'Saving...' : 'Save new password'}
                </button>

                <button type="button" className={styles.linkButton} onClick={() => router.replace('/')}>
                  Cancel
                </button>
              </form>
            )}
          </div>
        </section>
      </div>
    </main>
  )
}
