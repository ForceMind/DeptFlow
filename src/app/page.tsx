import LiveWorkspace from "../live/LiveWorkspace";
import metadata from "../../package.json";

export default function Home() {
  return <LiveWorkspace version={metadata.version} />;
}
