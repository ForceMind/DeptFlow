import type { Metadata } from "next";
import { JoinPage } from "../../live/JoinPage";

export const metadata: Metadata = { title: "申请加入组织 · DeptFlow", referrer: "no-referrer" };

export default function Page() {
  return <JoinPage />;
}
