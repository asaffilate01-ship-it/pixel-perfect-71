import { createFileRoute, Link } from "@tanstack/react-router";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { seo } from "@/lib/seo";
import "@/styles.launch-opening.css";

export const Route = createFileRoute("/delivery-terms")({
  head: () =>
    seo({
      title: "Luton Delivery — Terms & Conditions | MealDeck",
      description:
        "MealDeck Luton delivery terms, driving distances, fees, £15 minimum after discounts, delivery times and address requirements.",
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
          <p className="lm-eyebrow">MealDeck Luton · Delivery</p>
          <h1>Local delivery — terms &amp; conditions.</h1>
          <p>
            Delivery is offered from the MealDeck Luton kitchen at
            314–318 Selbourne Road, Luton, LU4 8NU, when delivery is shown as available at checkout.
          </p>

          <h2>Where do we deliver?</h2>
          <p>
            When checkout shows delivery by road distance, we use the driving route from the kitchen
            to the full address, up to 3 miles. Google Maps checks the route and Uber Direct confirms
            courier availability. The final fee is shown before you pay.
          </p>
          <p>
            When checkout offers free own-driver delivery, different coverage applies.
            Eligible destination postcodes must be within a 4 km straight-line radius of LU4 8NU.
            We check the postcode area using postcode coordinates, not driving distance. Enter your
            full postcode at checkout to check whether your address qualifies. If it is outside our
            current area, you can choose collection or kerbside pickup instead.
          </p>

          <h2>Minimum order and delivery fee</h2>
          <p>
            Road delivery costs £4.49 up to 1 mile, £5.49 over 1 to 1.5 miles, £6.49 over 1.5 to 2 miles,
            £6.99 over 2 to 2.5 miles and £7.49 over 2.5 to 3 miles. From £50 of food after discounts
            the delivery fee is £0. Free own-driver delivery has no delivery charge.
          </p>
          <p>
            Both options require at least £15.00 of food
            <strong> after all discounts and offers</strong>. This minimum is checked after any active discount, not against the original menu
            subtotal. If your final total is lower, add more items or choose collection or
            kerbside pickup, which have no delivery minimum.
          </p>

          <h2>Opening hours and availability</h2>
          <p>
            Check the current Luton weekly opening hours on our <Link to="/luton">location page</Link>.
            Collection, kerbside pickup and eligible delivery are offered during applicable opening
            hours only when the corresponding method is available at checkout. Kitchen and driver
            availability may change during service.
          </p>

          <h2>Address and contact details</h2>
          <p>
            You may check out as a guest. For delivery, provide your name, contact number,
            postcode, house or door number, road name and any relevant flat or building
            information. We use these details to prepare and hand over your order.
          </p>

          <h2>Delivery estimate</h2>
          <p>
            The checkout provides an estimated delivery time from verified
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
