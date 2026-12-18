import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { deliverInvite,deliverLoginCode,emailLoginAvailable } from "../lib/server/email";

describe("email delivery",()=>{
  const fetchEmail=vi.fn<typeof fetch>();
  beforeEach(()=>{
    fetchEmail.mockReset();
    vi.stubGlobal("fetch",fetchEmail);
    vi.stubEnv("IRON_EMAIL_MODE","resend");
    vi.stubEnv("RESEND_API_KEY","mock-key");
    vi.stubEnv("IRON_EMAIL_FROM","Iron Society <hello@send.example.com>");
    vi.stubEnv("RENDER_EXTERNAL_URL","https://iron-society.onrender.com");
    vi.stubEnv("IRON_PUBLIC_URL",undefined);
  });
  afterEach(()=>{
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  it("sends a sign-in code in a plain-text Resend request without logging it",async()=>{
    const info=vi.spyOn(console,"info").mockImplementation(()=>{});
    fetchEmail.mockResolvedValue(new Response(null,{status:200}));
    expect(emailLoginAvailable()).toBe(true);
    await expect(deliverLoginCode("athlete@example.com","012345")).resolves.toBe("sent");
    expect(fetchEmail).toHaveBeenCalledExactlyOnceWith("https://api.resend.com/emails",expect.objectContaining({
      method:"POST",headers:{Authorization:"Bearer mock-key","Content-Type":"application/json"},redirect:"error",
    }));
    expect(JSON.parse(String(fetchEmail.mock.calls[0][1]?.body))).toEqual({
      to:["athlete@example.com"],from:"Iron Society <hello@send.example.com>",subject:"Your Iron Society sign-in code",
      text:expect.stringContaining("012345. It expires in 10 minutes."),
    });
    expect(info).not.toHaveBeenCalled();
  });
  it("uses the Render URL for invitations, or the configured custom origin",async()=>{
    fetchEmail.mockResolvedValue(new Response(null,{status:200}));
    const path="/invite/test-token";
    await expect(deliverInvite("athlete@example.com","Foundry",path)).resolves.toBe("sent");
    vi.stubEnv("IRON_PUBLIC_URL","https://train.example.com");
    await expect(deliverInvite("athlete@example.com","Foundry",path)).resolves.toBe("sent");
    expect(fetchEmail.mock.calls.map(([,request])=>JSON.parse(String(request?.body)).text)).toEqual([
      expect.stringContaining(`https://iron-society.onrender.com${path}`),
      expect.stringContaining(`https://train.example.com${path}`),
    ]);
    await expect(deliverInvite("athlete@example.com","Foundry","//other.example.com/invite")).resolves.toBe("failed");
    expect(fetchEmail).toHaveBeenCalledTimes(2);
  });
  it("returns failure without logging provider errors or missing credentials",async()=>{
    const error=vi.spyOn(console,"error").mockImplementation(()=>{});
    fetchEmail.mockResolvedValueOnce(new Response("provider detail",{status:429})).mockRejectedValueOnce(new Error("transport detail"));
    await expect(deliverInvite("athlete@example.com","Foundry","/invite/test-token")).resolves.toBe("failed");
    await expect(deliverLoginCode("athlete@example.com","012345")).resolves.toBe("uncertain");
    vi.stubEnv("RESEND_API_KEY",undefined);
    expect(emailLoginAvailable()).toBe(false);
    await expect(deliverLoginCode("athlete@example.com","012345")).resolves.toBe("rejected");
    expect(fetchEmail).toHaveBeenCalledTimes(2);
    expect(error).not.toHaveBeenCalled();
  });
  it("keeps sandbox sign-in logging and copy-only invitations without an HTTP request",async()=>{
    vi.stubEnv("IRON_EMAIL_MODE","sandbox");
    const info=vi.spyOn(console,"info").mockImplementation(()=>{});
    expect(emailLoginAvailable()).toBe(true);
    await expect(deliverLoginCode("athlete@example.com","012345")).resolves.toBe("sent");
    await expect(deliverInvite("athlete@example.com","Foundry","/invite/test-token")).resolves.toBeUndefined();
    expect(info).toHaveBeenCalledWith("[sandbox email] %s verification code: %s","athlete@example.com","012345");
    expect(fetchEmail).not.toHaveBeenCalled();
  });
});
