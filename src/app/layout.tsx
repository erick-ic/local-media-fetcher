import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

const geistSans = localFont({
  src: "./fonts/GeistVF.woff",
  variable: "--font-geist-sans",
  weight: "100 900",
});
const geistMono = localFont({
  src: "./fonts/GeistMonoVF.woff",
  variable: "--font-geist-mono",
  weight: "100 900",
});

export const metadata: Metadata = {
  title: "Local Media Fetcher · 本地媒体下载台",
  description:
    "基于 yt-dlp 与 ffmpeg 的本地多平台视频 / 音频下载控制台，文件直接保存至 ~/Downloads",
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/icon-64.png", type: "image/png", sizes: "64x64" },
    ],
    apple: [{ url: "/apple-icon.png", sizes: "180x180" }],
  },
};

const THEME_BOOTSTRAP_SCRIPT = `(function(){try{
var root=document.documentElement;
var mode=localStorage.getItem("lmf-color-mode")||"light";
var dark=mode==="dark"||(mode==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches);
root.setAttribute("data-theme",dark?"dark":"light");
var presets=["ink","apple","indigo","violet","klein","emerald","cyan","orange","pink","rose","slate"];
var accent=localStorage.getItem("lmf-accent")||"apple";
if(accent==="custom"){
  var hex=localStorage.getItem("lmf-accent-custom")||"#007aff";
  var m=hex.trim().match(/^#?([0-9a-fA-F]{6})$/);
  var h=m?"#"+m[1].toLowerCase():"#007aff";
  var c=h.slice(1);
  var r=parseInt(c.substring(0,2),16),g=parseInt(c.substring(2,4),16),b=parseInt(c.substring(4,6),16);
  var cl=function(v){return Math.max(0,Math.min(255,Math.round(v)))};
  var tx=function(x){return cl(x).toString(16).padStart(2,"0")};
  var l="#"+tx(r+(255-r)*0.16)+tx(g+(255-g)*0.16)+tx(b+(255-b)*0.16);
  var d="#"+tx(r*0.84)+tx(g*0.84)+tx(b*0.84);
  var lum=(0.299*r+0.587*g+0.114*b)/255;
  root.setAttribute("data-accent","custom");
  root.style.setProperty("--accent",h);
  root.style.setProperty("--accent-light",l);
  root.style.setProperty("--accent-dark",d);
  root.style.setProperty("--accent-rgb",r+", "+g+", "+b);
  root.style.setProperty("--accent-secondary-rgb",cl(r+25)+", "+cl(g-15)+", "+cl(b+35));
  root.style.setProperty("--accent-on",lum>0.78?"#09090b":"#ffffff");
}else{
  root.setAttribute("data-accent",presets.indexOf(accent)>-1?accent:"apple");
}
}catch(e){}})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" data-accent="apple" data-theme="light" suppressHydrationWarning>
      <body
        className={`${geistSans.variable} ${geistMono.variable} apple-canvas min-h-screen font-sans text-zinc-900 antialiased dark:text-zinc-100`}
      >
        <script
          // 在首屏渲染前恢复明暗模式与 Liquid Glass 主题色，避免闪烁
          dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP_SCRIPT }}
        />
        {children}
      </body>
    </html>
  );
}
