import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "DeptFlow · 部门工作台",
  description: "部门周计划、交付验收与周报审核工作台",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
