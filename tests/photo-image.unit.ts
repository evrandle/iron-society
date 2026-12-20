import { expect,it } from "vitest";
import { photoDimensions } from "../lib/photo-image";
import { photoInput,photoLinkExpiration } from "../lib/server/club-history";

it("fits photos inside 1600px without cropping or enlarging",()=>{
  expect(photoDimensions(4000,3000)).toEqual({width:1600,height:1200});
  expect(photoDimensions(3000,4000)).toEqual({width:1200,height:1600});
  expect(photoDimensions(320,200)).toEqual({width:320,height:200});
  expect(photoDimensions(1,7000)).toEqual({width:1,height:1600});
});

it("requires a date only for vault uploads and defaults to no caption",()=>{
  const data="YWJj";
  expect(photoInput.safeParse({data}).success).toBe(false);
  expect(photoInput.parse({data,takenOn:"2026-01-01"}).caption).toBe("");
  expect(photoInput.parse({data,workout:"123e4567-e89b-42d3-a456-426614174000"}).caption).toBe("");
});

it("keeps the same photo link expiration until the next hour, with at least an hour left",()=>{
  const start=Date.parse("2026-01-01T10:00:00Z"),hour=60*60_000;
  expect(photoLinkExpiration(start)).toBe(start+2*hour);
  expect(photoLinkExpiration(start+8_000)).toBe(start+2*hour);
  expect(photoLinkExpiration(start+hour-1)).toBe(start+2*hour);
  expect(photoLinkExpiration(start+hour)).toBe(start+3*hour);
});
