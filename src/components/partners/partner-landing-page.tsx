"use client";

import { FormEvent, PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { PhoneInput } from "@/components/ui/phone-input";
import { PartnerProductPreview } from "./partner-product-preview";
import "./partner-landing.css";
import {
  isComplexPartnerPassword,
  isValidPartnerDomain,
  isValidPartnerEmail,
  PARTNER_DOMAIN_EXAMPLE,
  partnerPasswordChecks,
} from "@/lib/white-label-partner-types";

function usePrefersReducedMotion() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduce(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return reduce;
}

type PartnerDoc = {
  slug: "msa" | "terms" | "privacy";
  title: string;
  subtitle?: string;
  version: number;
  sections: Array<{ title: string; body: string }>;
};

const COUNTRIES = [
  "United States",
  "Canada",
  "United Kingdom",
  "Pakistan",
  "United Arab Emirates",
  "Saudi Arabia",
  "India",
  "Australia",
  "Germany",
  "France",
  "Netherlands",
  "China",
  "Mexico",
  "Brazil",
  "Other",
];

const EMPTY = {
  legalName: "",
  email: "",
  contactNumber: "",
  businessName: "",
  businessAddress: "",
  city: "",
  state: "",
  zipCode: "",
  businessTaxId: "",
  country: "United States",
  website: "",
  expectedMonthlyClients: "",
  requestedDomain: "",
  brandName: "",
  loginEmail: "",
  loginPassword: "",
  confirmPassword: "",
  setupNotes: "",
  signatureName: "",
  companyFax: "",
};

function phoneDigits(value: string): string {
  return value.replace(/\D/g, "");
}

function fieldValue(formEl: HTMLFormElement | null, name: string, fallback: string): string {
  if (!formEl) return fallback;
  const field = formEl.elements.namedItem(name);
  if (field && "value" in field) return String(field.value || "");
  return fallback;
}

export function PartnerLandingPage() {
  const [step, setStep] = useState(1);
  const [form, setForm] = useState(EMPTY);
  const [docs, setDocs] = useState<PartnerDoc[]>([]);
  const [acceptMsa, setAcceptMsa] = useState(false);
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [acceptPrivacy, setAcceptPrivacy] = useState(false);
  const [authorityConfirmed, setAuthorityConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [doneId, setDoneId] = useState<string | null>(null);
  const reduceMotion = usePrefersReducedMotion();
  const pageRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    void fetch("/api/white-label-partner-documents")
      .then((res) => res.json())
      .then((data) => setDocs(Array.isArray(data.documents) ? data.documents : []))
      .catch(() => setDocs([]));
  }, []);

  useEffect(() => {
    const root = pageRef.current;
    if (!root) return;
    const nodes = Array.from(root.querySelectorAll<HTMLElement>("[data-reveal]"));
    if (reduceMotion) {
      nodes.forEach((node) => node.classList.add("is-in"));
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-in");
            observer.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.16, rootMargin: "0px 0px -8% 0px" }
    );
    nodes.forEach((node) => observer.observe(node));
    const fallback = window.setTimeout(() => {
      nodes.forEach((node) => node.classList.add("is-in"));
    }, 900);
    return () => {
      observer.disconnect();
      window.clearTimeout(fallback);
    };
  }, [reduceMotion, step, doneId]);

  const passwordChecks = useMemo(() => partnerPasswordChecks(form.loginPassword), [form.loginPassword]);
  const passwordsMatch = form.loginPassword.length > 0 && form.loginPassword === form.confirmPassword;

  function patch(partial: Partial<typeof EMPTY>) {
    setForm((prev) => ({ ...prev, ...partial }));
  }

  function syncVisibleFields() {
    const formEl = formRef.current;
    if (!formEl) return form;
    const next = {
      ...form,
      legalName: fieldValue(formEl, "legalName", form.legalName),
      email: fieldValue(formEl, "email", form.email),
      businessName: fieldValue(formEl, "businessName", form.businessName),
      businessTaxId: fieldValue(formEl, "businessTaxId", form.businessTaxId),
      businessAddress: fieldValue(formEl, "businessAddress", form.businessAddress),
      state: fieldValue(formEl, "state", form.state),
      city: fieldValue(formEl, "city", form.city),
      zipCode: fieldValue(formEl, "zipCode", form.zipCode),
      website: fieldValue(formEl, "website", form.website),
      expectedMonthlyClients: fieldValue(formEl, "expectedMonthlyClients", form.expectedMonthlyClients),
      requestedDomain: fieldValue(formEl, "requestedDomain", form.requestedDomain),
      brandName: fieldValue(formEl, "brandName", form.brandName),
      loginEmail: fieldValue(formEl, "loginEmail", form.loginEmail),
      loginPassword: fieldValue(formEl, "loginPassword", form.loginPassword),
      confirmPassword: fieldValue(formEl, "confirmPassword", form.confirmPassword),
      setupNotes: fieldValue(formEl, "setupNotes", form.setupNotes),
      signatureName: fieldValue(formEl, "signatureName", form.signatureName),
    };
    setForm(next);
    return next;
  }

  function goNext() {
    setError(null);
    const values = syncVisibleFields();
    if (step === 1) {
      if (
        !values.legalName.trim() ||
        !isValidPartnerEmail(values.email) ||
        phoneDigits(values.contactNumber).length < 8 ||
        !values.businessName.trim() ||
        !values.businessTaxId.trim() ||
        !values.businessAddress.trim() ||
        !values.country.trim() ||
        !values.state.trim() ||
        !values.city.trim() ||
        !values.zipCode.trim()
      ) {
        setError("Please complete every required business field, including country code and address details.");
        return;
      }
    }
    if (step === 2) {
      if (!isValidPartnerDomain(values.requestedDomain)) {
        setError(`Enter your domain, such as ${PARTNER_DOMAIN_EXAMPLE}.`);
        return;
      }
      if (!isValidPartnerEmail(values.loginEmail)) {
        setError("Enter a valid login email.");
        return;
      }
      if (!isComplexPartnerPassword(values.loginPassword)) {
        setError("Password must be at least 10 characters and include an uppercase letter, a lowercase letter, a number, and a symbol.");
        return;
      }
      if (values.loginPassword !== values.confirmPassword) {
        setError("Passwords do not match.");
        return;
      }
    }
    setStep((value) => Math.min(3, value + 1));
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const values = syncVisibleFields();
    if (!acceptMsa || !acceptTerms || !acceptPrivacy || !authorityConfirmed || !values.signatureName.trim()) {
      setError("Preview the agreements, accept them, and sign with your legal name.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/white-label-applications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...values,
          acceptMsa,
          acceptTerms,
          acceptPrivacy,
          authorityConfirmed,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not submit application.");
      setDoneId(String(data.applicationId || ""));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not submit application.");
    } finally {
      setSubmitting(false);
    }
  }

  function onMagnet(event: PointerEvent<HTMLElement>) {
    if (reduceMotion) return;
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    const x = event.clientX - rect.left - rect.width / 2;
    const y = event.clientY - rect.top - rect.height / 2;
    el.style.transform = `translate(${x * 0.16}px, ${y * 0.22}px)`;
  }

  function onMagnetLeave(event: PointerEvent<HTMLElement>) {
    event.currentTarget.style.transform = "";
  }

  function onTilt(event: PointerEvent<HTMLElement>) {
    if (reduceMotion) return;
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    el.style.setProperty("--tilt-x", `${((0.5 - y) * 12).toFixed(2)}deg`);
    el.style.setProperty("--tilt-y", `${((x - 0.5) * 16).toFixed(2)}deg`);
    el.style.setProperty("--glow-x", `${(x * 100).toFixed(1)}%`);
    el.style.setProperty("--glow-y", `${(y * 100).toFixed(1)}%`);
  }

  function onTiltLeave(event: PointerEvent<HTMLElement>) {
    const el = event.currentTarget;
    el.style.setProperty("--tilt-x", "0deg");
    el.style.setProperty("--tilt-y", "0deg");
  }

  return (
    <div className="wl-page" ref={pageRef}>
      <nav className="wl-nav">
        <div className="wl-brand">
          <img src="/prepcorex-partners-logo.png" alt="PrepCorex" />
        </div>
        <button
          type="button"
          className="wl-nav-cta"
          onPointerMove={onMagnet}
          onPointerLeave={onMagnetLeave}
          onClick={() => document.getElementById("apply")?.scrollIntoView({ behavior: "smooth" })}
        >
          Apply Now
        </button>
      </nav>

      <header className="wl-hero">
        <div className="wl-hero-copy" data-reveal>
          <div className="wl-kicker">White-Label Partner Program</div>
          <h1>
            Launch Your Brand
            <span>On a Proven Warehouse OS.</span>
          </h1>
          <p>
            Give your clients a fulfillment platform with your name, your domain, and your login.
            Apply in three steps. Our team reviews every agreement before setup begins.
          </p>
          <div className="wl-hero-actions">
            <button
              type="button"
              className="wl-btn wl-btn-primary"
              onPointerMove={onMagnet}
              onPointerLeave={onMagnetLeave}
              onClick={() => document.getElementById("apply")?.scrollIntoView({ behavior: "smooth" })}
            >
              Start Application
            </button>
            <a className="wl-btn wl-btn-ghost" href="#how-it-works" onPointerMove={onMagnet} onPointerLeave={onMagnetLeave}>
              See How It Works
            </a>
          </div>
          <div className="wl-hero-pills">
            <span>Your Domain</span>
            <span>Your Login</span>
            <span>Warehouse OS</span>
          </div>
        </div>
        <PartnerProductPreview />
      </header>

      <section className="wl-section" id="how-it-works">
        <div className="wl-grid">
          <article className="wl-card" data-reveal onPointerMove={onTilt} onPointerLeave={onTiltLeave}>
            <div className="wl-kicker">01</div>
            <h3>Tell Us Who You Are</h3>
            <p>Legal name, business details, EIN, and a complete business address.</p>
          </article>
          <article className="wl-card" data-reveal onPointerMove={onTilt} onPointerLeave={onTiltLeave}>
            <div className="wl-kicker">02</div>
            <h3>Choose Your Setup</h3>
            <p>Requested domain, partner login email, and a complex password for the first owner account.</p>
          </article>
          <article className="wl-card" data-reveal onPointerMove={onTilt} onPointerLeave={onTiltLeave}>
            <div className="wl-kicker">03</div>
            <h3>Review and Sign</h3>
            <p>Preview the partner MSA, Terms, and Privacy Policy, then sign and submit for review.</p>
          </article>
        </div>
      </section>

      <section className="wl-section wl-apply" id="apply">
        <div className="wl-apply-left" data-reveal>
          <div className="wl-kicker">Application</div>
          <h2>
            Three Steps.
            <span>Then We Take It from Here.</span>
          </h2>
          <p className="wl-muted">
            Setup usually takes less than 48 hours after review. If request volume is high, we will keep you updated.
          </p>
          <PartnerProductPreview />
        </div>

        <form className="wl-form" ref={formRef} onSubmit={onSubmit} data-reveal>
          {doneId ? (
            <div className="wl-success">
              <div className="wl-kicker">Submitted</div>
              <h3>Application Received</h3>
              <p className="wl-muted">
                Thank you for applying. This form only sends your details for review. It does not create an account. A confirmation email has been sent to you. Our team will review your agreements and contact you with the next steps.
              </p>
              <p className="wl-success-ref">Application Reference: {doneId}</p>
            </div>
          ) : (
            <>
              <div className="wl-steps" aria-hidden>
                {[1, 2, 3].map((n) => (
                  <div key={n} className={`wl-step ${step === n ? "is-on" : ""} ${step > n ? "is-done" : ""}`}>
                    <span />
                  </div>
                ))}
              </div>
              <p className="wl-muted" style={{ marginBottom: 16 }}>
                Step {step} of 3 · {step === 1 ? "Business Details" : step === 2 ? "White-Label Setup" : "Agreements and Signature"}
              </p>

              {step === 1 && (
                <div className="wl-fields">
                  <Field name="legalName" label="Full Legal Name *" value={form.legalName} onChange={(v) => patch({ legalName: v })} />
                  <Field name="email" label="Email Address *" value={form.email} onChange={(v) => patch({ email: v })} type="email" autoComplete="email" />
                  <div className="wl-field full">
                    <label htmlFor="contact-number">Contact Number *</label>
                    <div className="wl-phone" id="contact-number">
                      <PhoneInput
                        value={form.contactNumber}
                        onChange={(v) => patch({ contactNumber: v })}
                        placeholder="Phone Number"
                        defaultCountry="us"
                      />
                    </div>
                  </div>
                  <Field name="businessName" label="Business Name *" value={form.businessName} onChange={(v) => patch({ businessName: v })} />
                  <Field
                    name="businessTaxId"
                    label="Business Tax ID *"
                    value={form.businessTaxId}
                    onChange={(v) => patch({ businessTaxId: v })}
                    placeholder="XX-XXXXXXX"
                  />
                  <div className="wl-field full">
                    <label htmlFor="business-address">Business Address *</label>
                    <input
                      id="business-address"
                      name="businessAddress"
                      value={form.businessAddress}
                      onChange={(e) => patch({ businessAddress: e.target.value })}
                      onInput={(e) => patch({ businessAddress: e.currentTarget.value })}
                      placeholder="Street Address"
                    />
                  </div>
                  <div className="wl-field full">
                    <label htmlFor="country">Country *</label>
                    <select id="country" name="country" value={form.country} onChange={(e) => patch({ country: e.target.value })}>
                      {COUNTRIES.map((country) => (
                        <option key={country} value={country}>
                          {country}
                        </option>
                      ))}
                    </select>
                  </div>
                  <Field
                    name="state"
                    label="State or Province *"
                    value={form.state}
                    onChange={(v) => patch({ state: v })}
                  />
                  <Field name="city" label="City *" value={form.city} onChange={(v) => patch({ city: v })} />
                  <Field name="zipCode" label="ZIP / Postal Code *" value={form.zipCode} onChange={(v) => patch({ zipCode: v })} />
                  <Field name="website" label="Website" value={form.website} onChange={(v) => patch({ website: v })} />
                  <Field
                    name="expectedMonthlyClients"
                    label="Expected Monthly Clients"
                    value={form.expectedMonthlyClients}
                    onChange={(v) => patch({ expectedMonthlyClients: v })}
                  />
                  <div className="wl-field" style={{ position: "absolute", left: "-9999px" }} aria-hidden>
                    <label>Fax</label>
                    <input name="companyFax" value={form.companyFax} onChange={(e) => patch({ companyFax: e.target.value })} tabIndex={-1} />
                  </div>
                </div>
              )}

              {step === 2 && (
                <div className="wl-fields">
                  <div className="wl-field full">
                    <label htmlFor="requested-domain">
                      Requested Partner Domain *
                      <button
                        type="button"
                        className="wl-help"
                        title="Enter the domain where your clients will open your branded portal, for example partners.yourbrand.com. Do not include https://."
                        aria-label="Requested Partner Domain help"
                        onClick={() =>
                          window.alert(
                            "Enter the domain where your clients will open your branded portal, for example partners.yourbrand.com. Do not include https://."
                          )
                        }
                      >
                        ?
                      </button>
                    </label>
                    <input
                      id="requested-domain"
                      name="requestedDomain"
                      value={form.requestedDomain}
                      onChange={(e) => patch({ requestedDomain: e.target.value })}
                      onInput={(e) => patch({ requestedDomain: e.currentTarget.value })}
                      placeholder={PARTNER_DOMAIN_EXAMPLE}
                      autoComplete="off"
                    />
                  </div>
                  <Field
                    name="brandName"
                    label="App Name Your Clients Will See"
                    value={form.brandName}
                    onChange={(v) => patch({ brandName: v })}
                    placeholder={form.businessName || "Your Brand"}
                  />
                  <Field
                    name="loginEmail"
                    label="Login Email *"
                    value={form.loginEmail}
                    onChange={(v) => patch({ loginEmail: v })}
                    type="email"
                    autoComplete="email"
                  />
                  <Field
                    name="loginPassword"
                    label="Complex Login Password *"
                    value={form.loginPassword}
                    onChange={(v) => patch({ loginPassword: v })}
                    type="password"
                    autoComplete="new-password"
                  />
                  <Field
                    name="confirmPassword"
                    label="Confirm Password *"
                    value={form.confirmPassword}
                    onChange={(v) => patch({ confirmPassword: v })}
                    type="password"
                    autoComplete="new-password"
                  />
                  <div className="wl-field full">
                    <p className="wl-muted" style={{ fontSize: 13, margin: 0 }}>
                      Enter your own domain, such as {PARTNER_DOMAIN_EXAMPLE}. The password must be at least 10 characters and include an uppercase letter, a lowercase letter, a number, and a symbol.
                    </p>
                    <ul className="wl-rules">
                      <li className={passwordChecks.length ? "is-ok" : form.loginPassword ? "is-bad" : ""}>At least 10 characters</li>
                      <li className={passwordChecks.uppercase ? "is-ok" : form.loginPassword ? "is-bad" : ""}>One uppercase letter</li>
                      <li className={passwordChecks.lowercase ? "is-ok" : form.loginPassword ? "is-bad" : ""}>One lowercase letter</li>
                      <li className={passwordChecks.number ? "is-ok" : form.loginPassword ? "is-bad" : ""}>One number</li>
                      <li className={passwordChecks.symbol ? "is-ok" : form.loginPassword ? "is-bad" : ""}>One symbol</li>
                      <li className={passwordsMatch ? "is-ok" : form.confirmPassword ? "is-bad" : ""}>Passwords match</li>
                    </ul>
                  </div>
                  <div className="wl-field full">
                    <label htmlFor="setup-notes">Setup Notes</label>
                    <textarea
                      id="setup-notes"
                      name="setupNotes"
                      value={form.setupNotes}
                      onChange={(e) => patch({ setupNotes: e.target.value })}
                      onInput={(e) => patch({ setupNotes: e.currentTarget.value })}
                      placeholder="DNS contact, preferred go-live date, or branding notes"
                    />
                  </div>
                </div>
              )}

              {step === 3 && (
                <div>
                  {docs.length === 0 ? (
                    <p className="wl-muted">Loading the partner agreements…</p>
                  ) : (
                    docs.map((doc) => (
                      <div className="wl-doc" key={doc.slug}>
                        <div style={{ padding: "12px 14px", display: "flex", justifyContent: "space-between", gap: 12 }}>
                          <strong>{doc.title}</strong>
                          <a href={`/api/white-label-partner-documents/${doc.slug}/pdf`} target="_blank" rel="noreferrer">
                            Preview PDF
                          </a>
                        </div>
                        <div className="wl-doc-body">
                          {doc.subtitle ? <p className="wl-doc-sub">{doc.subtitle}</p> : null}
                          {doc.sections.map((section) => (
                            <section key={`${doc.slug}-${section.title}`}>
                              <h4>{section.title}</h4>
                              <p>{section.body}</p>
                            </section>
                          ))}
                        </div>
                      </div>
                    ))
                  )}
                  <label className="wl-check">
                    <input type="checkbox" checked={acceptMsa} onChange={(e) => setAcceptMsa(e.target.checked)} />
                    I have reviewed and accept the White-Label Partner Master Service Agreement.
                  </label>
                  <label className="wl-check">
                    <input type="checkbox" checked={acceptTerms} onChange={(e) => setAcceptTerms(e.target.checked)} />
                    I have reviewed and accept the White-Label Partner Terms of Service.
                  </label>
                  <label className="wl-check">
                    <input type="checkbox" checked={acceptPrivacy} onChange={(e) => setAcceptPrivacy(e.target.checked)} />
                    I have reviewed and accept the White-Label Partner Privacy Policy.
                  </label>
                  <label className="wl-check">
                    <input
                      type="checkbox"
                      checked={authorityConfirmed}
                      onChange={(e) => setAuthorityConfirmed(e.target.checked)}
                    />
                    I confirm I have authority to legally bind this business.
                  </label>
                  <div className="wl-field" style={{ marginTop: 12 }}>
                    <label htmlFor="signature-name">Print Your Legal Name *</label>
                    <input
                      id="signature-name"
                      name="signatureName"
                      value={form.signatureName}
                      onChange={(e) => patch({ signatureName: e.target.value })}
                      onInput={(e) => patch({ signatureName: e.currentTarget.value })}
                      placeholder={form.legalName || "Full Legal Name"}
                    />
                  </div>
                  <div className="wl-sign">{form.signatureName || "Your Signature"}</div>
                </div>
              )}

              {error ? <p className="wl-error">{error}</p> : null}

              <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginTop: 18 }}>
                <button
                  type="button"
                  className="wl-btn wl-btn-ghost"
                  onPointerMove={onMagnet}
                  onPointerLeave={onMagnetLeave}
                  onClick={() => setStep((value) => Math.max(1, value - 1))}
                  disabled={step === 1 || submitting}
                >
                  Back
                </button>
                {step < 3 ? (
                  <button
                    type="button"
                    className="wl-btn wl-btn-primary"
                    onPointerMove={onMagnet}
                    onPointerLeave={onMagnetLeave}
                    onClick={goNext}
                  >
                    Continue
                  </button>
                ) : (
                  <button
                    type="submit"
                    className="wl-btn wl-btn-primary"
                    disabled={submitting}
                    onPointerMove={onMagnet}
                    onPointerLeave={onMagnetLeave}
                  >
                    {submitting ? "Submitting…" : "Submit Application"}
                  </button>
                )}
              </div>
            </>
          )}
        </form>
      </section>
      <footer className="wl-footer">PrepCorex White-Label Partner Program. All rights reserved.</footer>
    </div>
  );
}

function Field({
  label,
  name,
  value,
  onChange,
  type = "text",
  placeholder,
  autoComplete,
}: {
  label: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  placeholder?: string;
  autoComplete?: string;
}) {
  const id = name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  return (
    <div className="wl-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        name={name}
        type={type}
        value={value}
        placeholder={placeholder}
        autoComplete={autoComplete}
        onChange={(e) => onChange(e.target.value)}
        onInput={(e) => onChange(e.currentTarget.value)}
      />
    </div>
  );
}
