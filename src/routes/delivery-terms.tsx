import { createFileRoute, Link } from "@tanstack/react-router";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { seo } from "@/lib/seo";
import "@/styles.launch-opening.css";

export const Route = createFileRoute("/delivery-terms")({
  head: () =>
    seo({
      title: "Free Luton Delivery — Terms & Conditions | MealDeck",
      description:
        "MealDeck Luton free own-driver delivery terms: available postcodes within 3 miles of LU4 8NU, £30 minimum after discounts, delivery times and address requirements.",
      path: "/delivery-terms",
    }),
  component: DeliveryTermsPage,
});

function DeliveryTermsPage() {
  return (
    <div className="md-marketing-shell">
      <SiteHeader />
      <main className="md-info-page">
        <div className="md-info-inner">
          <p className="lm-eyebrow">MealDeck Luton · Own-driver delivery</p>
          <h1>Free local delivery — terms &amp; conditions.</h1>
          <p>
            Due to popular demand, free delivery is offered from the MealDeck Luton kitchen at
            314–318 Selbourne Road, Luton, LU4 8NU, when delivery is shown as available at checkout.
          </p>

          <h2>Where do we deliver?</h2>
          <p>
            Eligible destination postcodes must be within a 3-mile straight-line radius of LU4 8NU.
            We check the postcode area using postcode coordinates, not driving distance. Enter your
            full postcode at checkout to check whether your address qualifies. If it is outside our
            current area, you can choose collection or kerbside pickup instead.
          </p>

          <h2>Minimum order and delivery fee</h2>
          <p>
            Delivery is free (£0 delivery charge) with a minimum payable order total of £30.00
            <strong> after all discounts and offers</strong>. This minimum is checked after any active discount, not against the original menu
            subtotal. If your final total is lower, add more items or choose collection or
            kerbside pickup, which have no delivery minimum.
          </p>

          <h2>Opening hours and availability</h2>
          <p>
            Check the current Luton weekly opening hours on our <Link to="/luton">location page</Link>.
            Collection, kerbside pickup and eligible delivery are offered during applicable opening
            hours only when the corresponding method is available at checkout. Kitchen and driver
            availability may change during service. On opening days, place immediate Click &amp; Collect
            and kerbside orders before 11pm UK time and delivery orders before 10:15pm.
            Check the estimated ready time before travelling.
          </p>

          <h2>Schedule for later</h2>
          <p>
            For individual website orders, choose an available handover time in UK time.
            Outside opening hours, you can pay now for an available Click &amp; Collect or kerbside
            slot on the next service date shown. Delivery remains same-day only.
            Allow at least 45 minutes from payment for pickup or kerbside and 75 minutes for
            own-driver delivery. The last scheduled handover times are 10:45pm for pickup or kerbside
            and 10:15pm for delivery. You can still choose immediate collection until 11pm.
            We recheck capacity before payment. Late payments need kitchen confirmation.
          </p>

          <h2>Address and contact details</h2>
          <p>
            You may check out as a guest. For delivery, provide your name, contact number,
            postcode, house or door number, road name and any relevant flat or building
            information. We use these details to prepare and hand over your order.
          </p>

          <h2>Delivery estimate</h2>
          <p>
            For ASAP orders, checkout provides an estimated delivery time of up to 60 minutes from verified
            payment. This is a service estimate, not live GPS courier tracking. You can follow
            the order's preparation and handover status using your order confirmation.
          </p>

          <h2>Checkout and alternatives</h2>
          <p>
            The website checks eligibility, discounts and final payable amount before payment.
            If delivery is not offered for your postcode or order, collection and kerbside pickup
            remain available when the kitchen is accepting orders. Please check every item,
            address and contact detail before confirming payment.
          </p>
          <p>
            MealDeck is a trading name of 313 Brands Ltd. For details about how your order and
            address information are handled, read our <Link to="/privacy">privacy notice</Link>.
          </p>
          <Link to="/menus" className="md-btn md-btn-red">
            Explore menus
          </Link>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
