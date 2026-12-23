package io.xwcode.mobile;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;

/** The first request can include a pairing hint. Only the origin is remembered. */
final class ServerAddress {
    final String url;
    final String origin;

    private ServerAddress(URI uri) {
        url = uri.toASCIIString();
        String scheme = uri.getScheme().toLowerCase(Locale.ROOT);
        int port = uri.getPort();
        boolean defaultPort = port == -1 || (scheme.equals("https") ? port == 443 : port == 80);
        origin = scheme + "://" + uri.getHost().toLowerCase(Locale.ROOT)
                + (defaultPort ? "" : ":" + port);
    }

    private static boolean localHost(String host) {
        if (host.equalsIgnoreCase("localhost") || host.equals("127.0.0.1") || host.equals("[::1]")) return true;
        // URI validates the IPv6 literal before we check its network prefix.
        if (host.startsWith("[")) return host.toLowerCase(Locale.ROOT).matches("\\[(fc|fd)[a-f0-9]{2}:[a-f0-9:]+\\]|\\[fe[89ab][a-f0-9]:[a-f0-9:]+\\]");
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) return false;
        for (String part : parts) {
            if (!part.matches("0|[1-9][0-9]{0,2}") || Integer.parseInt(part) > 255) return false;
        }
        int a = Integer.parseInt(parts[0]), b = Integer.parseInt(parts[1]);
        return a == 10 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168)
                || (a == 169 && b == 254) || (a == 100 && b >= 64 && b <= 127);
    }

    static ServerAddress parse(String value) {
        if (value == null) return null;
        try {
            URI uri = new URI(value.trim());
            if (!"http".equalsIgnoreCase(uri.getScheme()) && !"https".equalsIgnoreCase(uri.getScheme())) return null;
            if (uri.getHost() == null || uri.getRawUserInfo() != null || uri.getPort() == 0 || uri.getPort() > 65535) return null;
            if ("http".equalsIgnoreCase(uri.getScheme()) && !localHost(uri.getHost())) return null;
            return new ServerAddress(uri);
        } catch (URISyntaxException ignored) {
            return null;
        }
    }
}
