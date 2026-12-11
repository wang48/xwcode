import Foundation

struct ServerAddress {
    let url: URL
    let origin: URL

    init?(_ input: String) {
        let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.contains("\\"), let components = URLComponents(string: value),
              let scheme = components.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let host = components.host, !host.isEmpty,
              components.user == nil, components.password == nil,
              let url = components.url else { return nil }
        if let port = components.port, !(1...65535).contains(port) { return nil }
        self.url = url
        var base = URLComponents()
        base.scheme = scheme
        base.percentEncodedHost = components.percentEncodedHost?.lowercased()
        if components.port != (scheme == "https" ? 443 : 80) { base.port = components.port }
        guard let origin = base.url else { return nil }
        self.origin = origin
    }
}
