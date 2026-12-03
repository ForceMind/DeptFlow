import type { Metadata } from "next";
import { JoinPage } from "../../../live/JoinPage";

export const metadata: Metadata = { title: "激活账号 · DeptFlow", referrer: "no-referrer" };

export default function Page() {
  return <JoinPage activate />;
}
