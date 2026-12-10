import UIKit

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

final class ServerViewController: UIViewController, UITextFieldDelegate {
    private let address = UITextField()
    private let status = UILabel()
    private let addressKey = "serverOrigin"
    var savedAddress: String? { UserDefaults.standard.string(forKey: addressKey) }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "连接 XW Code"
        view.backgroundColor = .systemBackground

        let label = UILabel()
        label.text = "服务器地址或配对链接"
        label.font = .preferredFont(forTextStyle: .headline)
        label.adjustsFontForContentSizeCategory = true
        address.accessibilityLabel = label.text
        address.borderStyle = .roundedRect
        address.placeholder = "http://192.168.1.10:8080"
        address.keyboardType = .URL
        address.textContentType = .URL
        address.autocapitalizationType = .none
        address.autocorrectionType = .no
        address.returnKeyType = .go
        address.clearButtonMode = .whileEditing
        address.delegate = self

        status.textColor = .systemRed
        status.font = .preferredFont(forTextStyle: .footnote)
        status.numberOfLines = 0
        status.isHidden = true
        let connect = UIButton(configuration: .filled())
        connect.setTitle("连接", for: .normal)
        connect.addTarget(self, action: #selector(openServer), for: .touchUpInside)

        let stack = UIStackView(arrangedSubviews: [label, address, status, connect])
        stack.axis = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: safe.topAnchor, constant: 24),
            stack.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -20),
            address.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            connect.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
        ])
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        address.text = savedAddress
        status.isHidden = true
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        openServer()
        return false
    }

    @objc private func openServer() {
        guard let server = ServerAddress(address.text ?? "") else {
            status.text = "请输入完整的 http:// 或 https:// 地址。"
            status.isHidden = false
            UIAccessibility.post(notification: .announcement, argument: status.text)
            return
        }
        address.resignFirstResponder()
        UserDefaults.standard.set(server.origin.absoluteString, forKey: addressKey)
        address.text = server.origin.absoluteString
        navigationController?.pushViewController(BrowserViewController(server: server), animated: true)
    }
}
