import {
  foodAllergenLabels,
  parsePublicFoodInformation,
  type PublicFoodInformation,
} from "@/lib/mealdeck-food-information";

export function FoodInformation({
  information,
  customised = false,
}: {
  information?: PublicFoodInformation | undefined;
  customised?: boolean;
}) {
  const detail = parsePublicFoodInformation(information);
  return (
    <section className="lmc-food-information" aria-label="Ingredients and allergen information">
      <h3>Ingredients & allergens</h3>
      {detail.status === "reviewed" ? (
        <>
          <p className="lmc-food-information-status">
            Reviewed information for the standard base dish
          </p>
          {detail.serving && (
            <p>
              <strong>Serving:</strong> {detail.serving}
            </p>
          )}
          <p>
            <strong>Ingredients:</strong> {detail.ingredients}
          </p>
          <p>
            <strong>Contains:</strong>{" "}
            {detail.contains.length
              ? foodAllergenLabels(detail.contains)
              : "No listed allergen groups declared in this reviewed record."}
          </p>
          <p>
            <strong>May contain:</strong>{" "}
            {detail.mayContain.length
              ? foodAllergenLabels(detail.mayContain)
              : "No listed allergen groups declared in this reviewed record."}
          </p>
          <p>
            <strong>Preparation and cross-contact:</strong> {detail.crossContact}
          </p>
          <p>
            These lists do not establish that the food is allergen-free or suitable for your allergy
            or dietary needs.
          </p>
        </>
      ) : (
        <p>
          Ingredients and allergen information have not been confirmed for this dish. Ask the team
          to check the current recipe and preparation risks before ordering.
        </p>
      )}
      <p className="lmc-allergy">
        {customised
          ? "Your selected options, extras and substitutions may change the ingredients and allergens. Ask the team to confirm your exact combination before ordering."
          : "Sauces, sides, drinks and substitutions may have different ingredients and allergens. Check the exact meal with the team if you have an allergy or dietary need."}
      </p>
    </section>
  );
}
