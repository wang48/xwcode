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

    static ServerAddress parse(String value) {
        if (value == null) return null;
        try {
            URI uri = new URI(value.trim());
            if (!"http".equalsIgnoreCase(uri.getScheme()) && !"https".equalsIgnoreCase(uri.getScheme())) return null;
            if (uri.getHost() == null || uri.getRawUserInfo() != null || uri.getPort() == 0 || uri.getPort() > 65535) return null;
            return new ServerAddress(uri);
        } catch (URISyntaxException ignored) {
            return null;
        }
    }
}
