import { useSiteTitle } from "@/lib/store/hooks";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/terms")({
  component: TermsPage,
});

function TermsPage() {
  const siteTitle = useSiteTitle();

  return (
    <div className="mx-auto max-w-2xl space-y-8 px-6 py-10">
      <header className="space-y-2 border-b border-(--color-border) pb-6">
        <h1 className="font-display text-2xl font-semibold text-(--color-fg)">
          Terms &amp; Moderation Guidelines
        </h1>
        <p className="text-sm text-(--color-fg-muted)">
          House rules and moderation policy for {siteTitle}.
        </p>
      </header>

      <section className="space-y-3 border-b border-(--color-border) pb-6">
        <h2 className="text-base font-medium text-(--color-fg)">About</h2>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          {siteTitle} is a personal Streamplace node operated on the AT Protocol
          network. Note that capabilities such as streaming, uploading videos,
          or carrying remote streams are granted at the operator&apos;s
          discretion.
        </p>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          In pursuit of cultivating an authentic, positive, and diverse online
          environment, we kindly request all users to comply with the following
          Community Guidelines to help maintain a healthy digital ecosystem.
        </p>
      </section>

      <section className="space-y-2 border-b border-(--color-border) pb-6">
        <h2 className="text-base font-medium text-(--color-fg)">1. Scope</h2>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          These guidelines apply to anyone interacting with {siteTitle}:
          viewers, chatters, invited streamers, delegated moderators, and the
          node operator. Using this node implies accepting these terms. The
          platform is not open to people under the age of 18.
        </p>
      </section>

      <section className="space-y-3 border-b border-(--color-border) pb-6">
        <h2 className="text-base font-medium text-(--color-fg)">
          2. Our Values
        </h2>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          We encourage users to share content and engage in ways that reflect
          positive and respectful values. We encourage content that:
        </p>
        <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-(--color-fg-muted)">
          <li>Follows all applicable laws and regulations.</li>
          <li>Respects others and promoting kindness and fairness.</li>
          <li>Shares accurate and respectful information.</li>
          <li>
            Champions good ethics, virtues, and personal integrity; honors
            public order and propriety, and maintains social harmony
            <span className="mt-1 block text-xs text-(--color-fg-muted)">
              Note: This may include respectful engagement with civic
              institutions, including peaceful protesting, where laws allow for
              it.
            </span>
          </li>
          <li>
            Encourages healthy, constructive, and uplifting communication.
          </li>
        </ul>
      </section>

      <section className="space-y-3 border-b border-(--color-border) pb-6">
        <h2 className="text-base font-medium text-(--color-fg)">
          3. What is not allowed
        </h2>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          To keep the community safe and welcoming, content is prohibited if it:
        </p>
        <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-(--color-fg-muted)">
          <li>
            Violates applicable laws and regulations in our or the User&apos;s
            jurisdiction.
          </li>
          <li>
            Endangers public safety or heavily promotes unlawful activities.
          </li>
          <li>
            Harasses, stalks, threatens, or defames individuals or groups.
          </li>
          <li>
            Incites discrimination, hatred, or violence against minorities based
            on protected characteristics such as race, ethnicity, nationality,
            religion, gender, sexual orientation, disability, or other legally
            protected status.
          </li>
          <li>
            Promotes or glorifies terrorism, violent extremism, or criminal
            behavior.
          </li>
          <li>
            Contains sexually exploitative content, especially involving minors.
          </li>
          <li>
            Shares private or personal information without consent, violating
            privacy rights.
          </li>
          <li>
            Disseminates misinformation or rumors that can cause public harm or
            disrupt social order.
          </li>
          <li>
            Engages in spam, scams, deceptive marketing, or manipulation of
            platform systems.
          </li>
          <li>
            Contains content that is contrary to generally accepted community
            standards of decency and respect.
          </li>
          <li>
            Violates intellectual property rights or other lawful rights of
            others.
          </li>
        </ul>
      </section>
      <section className="space-y-4 border-b border-(--color-border) pb-6">
        <h2 className="text-base font-medium text-(--color-fg)">
          4. Safety of Minors
        </h2>

        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          We maintain a zero-tolerance approach to content that exploits,
          endangers, or targets minors, including:
        </p>
        <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-(--color-fg-muted)">
          <li>Any sexualized content involving minors (real or fictional)</li>
          <li>Depictions of abuse, neglect, or harm</li>
          <li>
            Unapproved sharing of minors&apos; personal or identifying
            information
          </li>
          <li>Content that encourages minors to engage in harmful behavior</li>
          <li>
            Attempts to bypass protections or moderation tools intended for
            youth safety
          </li>
        </ul>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          We may restrict, suspend, or terminate accounts flagged as belonging
          to or targeting minors, as applicable to relevant laws.
        </p>
      </section>
      <section className="space-y-4 border-b border-(--color-border) pb-6">
        <h2 className="text-base font-medium text-(--color-fg)">
          5a. Commercial and Promotional Content
        </h2>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          This is not a marketplace or an affiliate funnel.
        </p>
        <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-(--color-fg-muted)">
          <li>
            You can:
            <ul className="mt-1.5 list-disc space-y-1.5 pl-5">
              <li>Share your work, links, and projects</li>
              <li>Promote things you genuinely use or believe in</li>
              <li>Accept tips, donations, or sponsorships transparently</li>
            </ul>
          </li>
          <li>
            You can&apos;t:
            <ul className="mt-1.5 list-disc space-y-1.5 pl-5">
              <li>Use the platform primarily for commercial gain</li>
              <li>
                Sell risky or regulated goods/services (e.g. drugs, medical
                treatments, financial schemes)
              </li>
              <li>Misrepresent paid content or native advertising</li>
              <li>
                Link or divert users to spammy, unsafe, or unmoderated platforms
              </li>
            </ul>
          </li>
        </ul>
      </section>

      <section className="space-y-4 border-b border-(--color-border) pb-6">
        <h2 className="text-base font-medium text-(--color-fg)">
          5b. No Spam, Scams, or Manipulation
        </h2>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          We want a high-signal community. Please don't ruin it with low-effort,
          bad-faith, or nonhuman tactics. As such, the following is not allowed:
        </p>
        <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-(--color-fg-muted)">
          <li>
            Mass posting or heavily disruptive automation without permission
          </li>
          <li>Fake engagement (likes, reposts, comments, follows)</li>
          <li>Link farms, SEO spam, or clickbait</li>
          <li>Impersonation of individuals, brands, or organizations</li>
          <li>Multi-account abuse or astroturfing</li>
          <li>
            Content generated <em>primarily</em> by automated systems (e.g.
            fully AI-generated 'slop' audio/video)
          </li>
        </ul>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          We'll take action against any attempt to manipulate trust systems.
        </p>
      </section>

      <section className="space-y-4 border-b border-(--color-border) pb-6">
        <h2 className="text-base font-medium text-(--color-fg)">
          6a. Respectful Interaction
        </h2>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          Please treat others with respect. We do not allow:
        </p>
        <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-(--color-fg-muted)">
          <li>
            Harassment, including dogpiling, brigading, or malicious replies
          </li>
          <li>
            Hate speech, slurs, or discrimination targeting protected groups
          </li>
          <li>Defamation or smear campaigns</li>
          <li>
            Distribution of manipulated or misleading media (e.g. deepfakes)
          </li>
          <li>Threats of violence (even as jokes)</li>
          <li>Content intended to humiliate, dox, or incite against others</li>
        </ul>
      </section>

      <section className="space-y-4 border-b border-(--color-border) pb-6">
        <h2 className="text-base font-medium text-(--color-fg)">
          6b. Deceptive and Unsafe Conduct
        </h2>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          We want all our users to stay safe. We don't allow:
        </p>
        <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-(--color-fg-muted)">
          <li>Making false claims against public figures</li>
          <li>
            Dissemination of debunked misinformation in health and safety
            domains
          </li>
          <li>
            Dangerous acts that may incite imitation (e.g. reckless driving,
            fire misuse)
          </li>
          <li>
            Dangerous or hazardous activities without obvious safety precautions
            or warnings
          </li>
        </ul>
      </section>

      <section className="space-y-4 border-b border-(--color-border) pb-6">
        <h2 className="text-base font-medium text-(--color-fg)">
          7. No Sexually Explicit Content or Exploitation
        </h2>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          This is not an adult platform. While we respect sexual expression, we
          do not allow:
        </p>
        <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-(--color-fg-muted)">
          <li>Nudity intended to arouse or sexualize</li>
          <li>Sexually explicit language, imagery, or simulations</li>
          <li>Content that objectifies or exploits individuals</li>
          <li>Promotion of sexual services</li>
          <li>Links to explicit material hosted off-platform</li>
        </ul>
      </section>

      <section className="space-y-4 border-b border-(--color-border) pb-6">
        <h2 className="text-base font-medium text-(--color-fg)">
          8. Enforcement
        </h2>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          We may review reports and monitor activity to enforce these
          guidelines. Depending on the situation and severity, we may:
        </p>
        <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-(--color-fg-muted)">
          <li>Remove specific content</li>
          <li>Limit visibility</li>
          <li>
            Temporarily restrict or suspend an account from accessing our node
          </li>
          <li>Permanently disable access to your account on our node</li>
          <li>Report unlawful content to the appropriate parties</li>
        </ul>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          Appeals are welcome, however abuse of the appeal system may lead to
          consequences. These include access to appeal submissions permanently
          removed.
        </p>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          Please note that these guidelines are not exhaustive. The node
          operator reserves the right to moderate content, restrict
          capabilities, or revoke access for behavior that harms the community
          or violates the spirit of these rules, even if not explicitly listed
          above, and may update these terms as needed.
        </p>
      </section>

      <section className="space-y-2 border-b border-(--color-border) pb-6">
        <h2 className="text-base font-medium text-(--color-fg)">
          9. Reporting &amp; Contact
        </h2>
        <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-(--color-fg-muted)">
          <li>
            We encourage users to report any content or behavior that violates
            these guidelines. Reports will be handled confidentially. We strive
            for consistent and fair enforcement, and may release periodic
            transparency updates where possible.
          </li>
          <li>
            For reports, appeals, or takedown requests, email moderation at
            blume dot town.
          </li>
        </ul>
      </section>

      <section className="space-y-3 border-b border-(--color-border) pb-6">
        <h2 className="text-base font-medium text-(--color-fg)">
          10. Content Rights &amp; Copyright
        </h2>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          You keep ownership of what you stream or upload. By streaming or
          uploading on {siteTitle}, you grant this node permission to transcode,
          cache, store (when recordings or uploads are enabled), and deliver
          that media to viewers.
        </p>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          To request removal of infringing material, email moderation at blume
          dot town with the relevant link and details. Repeat infringers will
          lose access to this node.
        </p>
      </section>

      <section className="space-y-3 border-b border-(--color-border) pb-6">
        <h2 className="text-base font-medium text-(--color-fg)">
          11. Moderation &amp; AT Protocol Federation
        </h2>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          When a guideline is violated, the operator may hide or remove content
          on this node, require content warnings, revoke specific node
          capabilities (streaming, video uploads, remote carriage, or chat), or
          block an account from {siteTitle}.
        </p>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          Because Streamplace runs on AT Protocol, public records such as chat
          messages, follows, and stream metadata live on your Personal Data
          Server (PDS) and may be visible on other nodes. Removing or hiding
          content on {siteTitle} only affects this node and does not delete
          copies stored on your PDS or elsewhere on the network.
        </p>
        <p className="text-sm leading-relaxed text-(--color-fg-muted)">
          This node is maintained as a best-effort personal project with no
          uptime guarantee. Recordings and cached media may be pruned at any
          time, and the operator is not responsible for user-submitted content.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-base font-medium text-(--color-fg)">12. Privacy</h2>
        <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-(--color-fg-muted)">
          <li>
            <span className="font-medium text-(--color-fg)">
              Public AT Protocol data:
            </span>{" "}
            Chat messages, follows, profile and chat preferences, and livestream
            metadata live on your PDS and are public across the network.
          </li>
          <li>
            <span className="font-medium text-(--color-fg)">
              Node &amp; browser data:
            </span>{" "}
            Possible hosted video and VOD segments, short-lived operational logs
            (IP address, user agent, ingest and error diagnostics), and local
            browser storage (OAuth session tokens, player and chat preferences).
            This node does not sell your data or run third-party ad trackers.
          </li>
          <li>
            <span className="font-medium text-(--color-fg)">
              Deletion &amp; control:
            </span>{" "}
            You can revoke OAuth access from your PDS at any time, delete your
            own records on your PDS, or email moderation at blume dot town to
            request removal of hosted VODs or other data present on the node. We
            can not help with data stored on your PDS.
          </li>
        </ul>
      </section>
    </div>
  );
}
