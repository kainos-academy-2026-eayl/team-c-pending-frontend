import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import cache from "../src/cache";

vi.mock("../src/cache", () => ({
    default: vi.fn(async (_name: string, load: () => Promise<Response>) => {
        const response = await load();
        return response.ok ? response.json() : [];
    }),
}));

const products = [
    { productID: 1, name: "Pear", description: "A green pear", category: "Fruit", price: 1, quantity: 3, image: null },
    { productID: 2, name: "Apple", description: "A crisp apple", category: "Fruit", price: 2, quantity: 4, image: null },
    { productID: 3, name: "Bread", description: "Apple sourdough", category: "Bakery", price: 3, quantity: 2, image: null },
];
const apiFetch = vi.fn<typeof fetch>();

beforeEach(() => {
    vi.stubEnv("API_ADDRESS", "http://api.example");
    vi.stubGlobal("fetch", apiFetch);
    apiFetch.mockImplementation(async (input) => {
        const url = new URL(String(input));
        if (url.pathname === "/products/categories") return Response.json(["Fruit", "Bakery", "Fruit & veg"]);
        if (url.pathname === "/products/category") {
            return Response.json(products.filter(product => product.category === url.searchParams.get("category")));
        }
        if (url.pathname === "/products") return Response.json(products);
        throw new Error(`Unexpected API request: ${url.pathname}`);
    });
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
});

describe("Product search", () => {
    it.each([
        ["", ["Apple", "Bread", "Pear"]],
        ["?q=apple", ["Apple", "Bread"]],
        ["?q=%20%20APPLE%20%20", ["Apple", "Bread"]],
        ["?q=green", ["Pear"]],
        ["?q=unknown", []],
        ["?q=%20%20", ["Apple", "Bread", "Pear"]],
        ["?q=apple&category=Fruit", ["Apple"]],
        ["?q=&category=Fruit", ["Apple", "Pear"]],
    ])("filters and sorts products with %s", async (query, expectedNames) => {
        const response = await request(createApp()).get(`/products${query}`).expect(200);
        const names = [...response.text.matchAll(/data-test-id="product-name">([^<]+)<\/h2>/g)]
            .map(match => match[1]);
        expect(names).toEqual(expectedNames);
        expect(response.text.includes("No products match your search.")).toBe(expectedNames.length === 0);
    });

    it("renders an accessible search form and retains the search and category", async () => {
        const response = await request(createApp()).get("/products?q=%20apple%20&category=Fruit").expect(200);
        expect(response.text).toContain('action="/products" method="get"');
        expect(response.text).toContain('role="search"');
        expect(response.text).toContain('for="product-search"');
        expect(response.text).toContain('value="apple"');
        expect(response.text).toContain('type="hidden" name="category" value="Fruit"');
        expect(response.text).toContain('href="/products?q=apple"');
        expect(response.text).toContain('href="/products?category=Bakery&amp;q=apple"');
        expect(response.text).toContain('href="/products?category=Fruit%20%26%20veg&amp;q=apple"');
        expect(apiFetch).toHaveBeenCalledWith("http://api.example/products/category?category=Fruit");
    });

    it("escapes search text and encodes it in category links", async () => {
        const response = await request(createApp())
            .get("/products").query({ q: '<script>alert("x")</script>&' }).expect(200);
        expect(response.text).not.toContain('<script>alert("x")</script>');
        expect(response.text).toContain("&lt;script&gt;");
        expect(response.text).toContain("q=%3Cscript%3Ealert(%22x%22)%3C%2Fscript%3E%26");
    });

    it.each(["?q=apple&q=pear", "?category=Fruit&category=Bakery"])(
        "rejects invalid query parameters: %s", async (query) => {
            const response = await request(createApp()).get(`/products${query}`).expect(400);
            expect(response.text).toBe("Invalid search or category");
            expect(apiFetch).not.toHaveBeenCalled();
        },
    );

    it("surfaces API errors instead of showing an empty search result", async () => {
        apiFetch.mockResolvedValueOnce(Response.json({ error: "Unavailable" }, { status: 503 }));
        const response = await request(createApp()).get("/products?q=apple").expect(503);
        expect(response.text).toBe("Unable to load products");
    });

    it("preserves API error status with the real cache and does not cache failures", async () => {
        const { default: actualCache } = await vi.importActual<typeof import("../src/cache")>("../src/cache");
        for (let attempt = 0; attempt < 2; attempt++) {
            vi.mocked(cache).mockImplementationOnce(actualCache);
            apiFetch.mockResolvedValueOnce(Response.json({ error: "Unavailable" }, { status: 503 }));
            const response = await request(createApp()).get("/products?q=apple&category=Unavailable").expect(503);
            expect(response.text).toBe("Unable to load products");
        }
        expect(apiFetch).toHaveBeenCalledTimes(2);
    });

    it("includes the shared search on other pages", async () => {
        const response = await request(createApp()).get("/login").expect(200);
        expect(response.text).toContain('role="search"');
        expect(response.text).not.toContain('type="hidden" name="category"');
        expect(response.text).not.toContain('src="/search.js"');
    });

    it.each(["/products", "/"])("loads scripts with matching CSP nonces on %s", async (path) => {
        const originalFetch = apiFetch.getMockImplementation()!;
        apiFetch.mockImplementation((...args) => {
            if (new URL(String(args[0])).pathname === "/products/best-sellers") {
                return Promise.resolve(Response.json(products));
            }
            return originalFetch(...args);
        });
        const app = createApp();
        const response = await request(app).get(path).expect(200);
        const nonce = response.headers["content-security-policy"]?.match(/'nonce-([^']+)'/)?.[1];
        expect(nonce).toBeTruthy();
        expect(response.text).toContain(`<script nonce="${nonce}" src="/search.js" defer></script>`);
        if (path === "/") {
            expect(response.text).toContain(`<script nonce="${nonce}" src="/products.js" defer></script>`);
        }
        expect(response.text).toContain('id="search-status" role="status" aria-live="polite"');
        const script = await request(app).get("/search.js").expect(200);
        expect(script.text).toContain('searchInput.addEventListener("input"');
    });

    it("filters homepage searches without fetching the best-sellers carousel", async () => {
        const response = await request(createApp()).get("/?q=green").expect(200);
        expect(response.text).toContain('data-test-id="product-name">Pear</h2>');
        expect(response.text).not.toContain('data-test-id="product-name">Apple</h2>');
        expect(response.text).not.toContain('id="best-sellers-globe"');
        expect(response.text).toContain('src="/search.js"');
        expect(apiFetch).not.toHaveBeenCalledWith("http://api.example/products/best-sellers");
    });
});
