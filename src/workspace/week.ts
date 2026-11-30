import { WEEK, type Delivery } from "../planning/model";

export function deliveriesThisWeek(deliveries: Delivery[]) {
  const start = Date.parse(WEEK.start + "T00:00:00+08:00");
  const end = Date.parse(WEEK.cutoff);
  return deliveries.filter(({ acceptedAt }) => {
    const when = Date.parse(acceptedAt);
    return start <= when && when < end;
  });
}
