import type { MetadataRoute } from "next";
export default function manifest():MetadataRoute.Manifest {
  return {name:"Iron Society",short_name:"Iron Society",start_url:"/home",display:"standalone",background_color:"#faf7ed",theme_color:"#123b30",icons:[{src:"/shield.svg",sizes:"any",type:"image/svg+xml",purpose:"any"}],
    shortcuts:[{name:"Iron Society quick view",short_name:"Quick view",url:"/quick"}]};
}
