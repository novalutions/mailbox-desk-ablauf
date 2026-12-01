<#
Mailbox Desk: Rechte der Azure Function in Exchange Online einrichten (RBAC for Applications).

Die Function App meldet sich mit ihrer verwalteten Identität bei Graph an. Das Skript sorgt dafür,
dass diese Identität nur die angegebenen Postfächer lesen und daraus senden darf:
Postfächer markieren (CustomAttribute15 = MailboxDesk, mit -Feld eine andere Nummer 1-15), Bereich anlegen, Identität in Exchange
bekannt machen, Rolle "Application Mail Full Access" auf den Bereich zuweisen, Ergebnis prüfen.
Jeder Schritt lässt sich wiederholen, ein zweiter Lauf ändert nichts.

Ausführen in der Azure Cloud Shell (PowerShell). Anmelden mit einem Konto mit Organization Management
bzw. Globaler Administrator.

Aufruf:
  ./exchange-rechte.ps1 -FunctionApp func-mailboxdesk-abc123 -Abo <Abonnement-ID> -Postfach support@firma.de, vertrieb@firma.de
  -Abo ist das Abonnement der Function App (steht im fertigen Befehl aus den Ausgaben). Ohne -Abo gilt das Standard-Abo der Cloud Shell.
  Ist CustomAttribute15 schon anders belegt, eine freie Nummer wählen, z. B. -Feld 14
#>
param(
    [Parameter(Mandatory = $true)][string]$FunctionApp,
    [string]$Abo,
    [Parameter(Mandatory = $true)][string[]]$Postfach,
    [ValidateRange(1, 15)][int]$Feld = 15
)

$ErrorActionPreference = 'Stop'

$markierung = 'MailboxDesk'
$attribut = "CustomAttribute$Feld"
$scopeName = 'Mailbox Desk Postfaecher'
$rolle = 'Application Mail Full Access'
# Name je Function App, damit eine frühere Installation im selben Tenant nicht als vorhanden gilt
$zuweisung = "Mailbox Desk $FunctionApp"
# Abonnement der Function App, sonst sucht az im Standard-Abo der Cloud Shell (kann ein anderes sein)
$aboArg = @()
if ($Abo) { $aboArg = @('--subscription', $Abo) }

function Show-Banner {
    $zeilen = @(
        '███╗   ██╗ ██████╗ ██╗   ██╗ █████╗ ██╗     ██╗   ██╗████████╗██╗ ██████╗ ███╗   ██╗███████╗'
        '████╗  ██║██╔═══██╗██║   ██║██╔══██╗██║     ██║   ██║╚══██╔══╝██║██╔═══██╗████╗  ██║██╔════╝'
        '██╔██╗ ██║██║   ██║██║   ██║███████║██║     ██║   ██║   ██║   ██║██║   ██║██╔██╗ ██║███████╗'
        '██║╚██╗██║██║   ██║╚██╗ ██╔╝██╔══██║██║     ██║   ██║   ██║   ██║██║   ██║██║╚██╗██║╚════██║'
        '██║ ╚████║╚██████╔╝ ╚████╔╝ ██║  ██║███████╗╚██████╔╝   ██║   ██║╚██████╔╝██║ ╚████║███████║'
        '╚═╝  ╚═══╝ ╚═════╝   ╚═══╝  ╚═╝  ╚═╝╚══════╝ ╚═════╝    ╚═╝   ╚═╝ ╚═════╝ ╚═╝  ╚═══╝╚══════╝'
    )
    # Firmenfarben von oben nach unten (#AD87FF → #7458E8 → #6721FF); ohne 24-Bit-Farben die nächsten der 256 Standardfarben
    $rgb = @('173;135;255', '154;119;247', '135;104;239', '116;88;232', '109;61;243', '103;33;255')
    $farbe256 = @(141, 141, 135, 99, 99, 93)
    $esc = [char]27

    $farbig = $false
    try { $farbig = [bool]$Host.UI.SupportsVirtualTerminal -and -not $env:NO_COLOR } catch { $farbig = $false }
    $echtfarben = $env:COLORTERM -in @('truecolor', '24bit')
    $breite = 0
    try { $breite = $Host.UI.RawUI.WindowSize.Width } catch { $breite = 0 }

    Write-Host ''
    if ($breite -gt $zeilen[0].Length) {
        for ($i = 0; $i -lt $zeilen.Count; $i++) {
            if (-not $farbig) { Write-Host $zeilen[$i] }
            elseif ($echtfarben) { Write-Host "$esc[38;2;$($rgb[$i])m$($zeilen[$i])$esc[0m" }
            else { Write-Host "$esc[38;5;$($farbe256[$i])m$($zeilen[$i])$esc[0m" }
        }
    }
    # Schmales Fenster oder Breite unbekannt: nur der Name in einer Zeile
    elseif ($farbig) { Write-Host "$esc[1;38;5;99mnovalutions$esc[0m" }
    else { Write-Host 'novalutions' }
    Write-Host 'Mailbox Desk · Exchange-Rechte einrichten' -ForegroundColor DarkGray
}

function Show-ExchangeHinweis {
    Write-Host ''
    Write-Host 'Das angemeldete Konto hat in Exchange nicht die nötige Rolle.' -ForegroundColor Yellow
    Write-Host '- Das Konto braucht Organization Management bzw. Globaler Administrator.'
    Write-Host '- Bei PIM die Rolle zuerst aktivieren.'
    Write-Host '- Dann Disconnect-ExchangeOnline ausführen und das Skript neu starten (Anmeldung mit Code).'
}

Show-Banner

try {
    # a) Function App und Identität per az holen
    $principalId = (az resource list @aboArg --name $FunctionApp --resource-type Microsoft.Web/sites --query "[0].identity.principalId" -o tsv 2>$null)
    if ($LASTEXITCODE -ne 0) { throw 'az konnte nicht abgefragt werden. Anmeldung (az login) und Abonnement (-Abo) prüfen.' }
    $principalId = "$principalId".Trim()
    if (-not $principalId) {
        $gefunden = (az resource list @aboArg --name $FunctionApp --resource-type Microsoft.Web/sites --query "[0].name" -o tsv 2>$null)
        if (-not "$gefunden".Trim()) {
            throw "Function App '${FunctionApp}' nicht gefunden. Name und Abonnement prüfen (-Abo bzw. den fertigen Befehl aus den Ausgaben der Bereitstellung verwenden)."
        }
        throw "Die Function App '${FunctionApp}' hat keine systemzugewiesene Identität (Function App > Identität > Systemzugewiesen > Ein)."
    }
    $appId = (az ad sp show --id $principalId --query appId -o tsv 2>$null)
    if ($LASTEXITCODE -ne 0 -or -not "$appId".Trim()) {
        throw "Die Anwendungs-ID zur Identität ${principalId} konnte nicht gelesen werden (Abo/Tenant prüfen, az ad sp show)."
    }
    $appId = "$appId".Trim()

    # b) Überblick vor dem Ändern
    $konto = az account show @aboArg --query "{user:user.name, abo:name, tenant:tenantId}" -o json | ConvertFrom-Json
    Write-Host ''
    Write-Host 'Azure-Konto:  ' $konto.user
    Write-Host 'Abonnement:   ' $konto.abo
    Write-Host 'Function App: ' $FunctionApp
    Write-Host 'principalId:  ' $principalId
    Write-Host 'appId:        ' $appId
    Write-Host 'Postfächer:   ' ($Postfach -join ', ')
    Write-Host ''

    # c) Exchange verbinden und Berechtigung prüfen
    $verbunden = $false
    try { $verbunden = [bool](Get-ConnectionInformation | Where-Object { $_.State -eq 'Connected' }) } catch { $verbunden = $false }
    if (-not $verbunden) {
        Connect-ExchangeOnline -Device -ShowBanner:$false
    }
    $fehlend = @('New-ManagementScope', 'New-ManagementRoleAssignment', 'New-ServicePrincipal') |
        Where-Object { -not (Get-Command $_ -ErrorAction SilentlyContinue) }
    if ($fehlend) {
        Write-Host ('Fehlende Befehle: ' + ($fehlend -join ', ')) -ForegroundColor Red
        Show-ExchangeHinweis
        exit 1
    }
    $exo = Get-ConnectionInformation | Select-Object -First 1
    Write-Host 'Exchange-Konto:' $exo.UserPrincipalName
    Write-Host ''

    # d) Organisation für RBAC anpassen, falls noch nie geschehen
    if ((Get-OrganizationConfig).IsDehydrated) {
        Write-Host 'Organisation ist noch nicht angepasst, führe Enable-OrganizationCustomization aus ...'
        Enable-OrganizationCustomization
        Write-Host 'Hinweis: Das kann einige Minuten dauern. Bei Fehlern danach Disconnect-ExchangeOnline und das Skript neu starten.' -ForegroundColor Yellow
    }

    # e) Postfächer markieren (nichts überschreiben)
    foreach ($adresse in $Postfach) {
        $mbx = try { Get-Mailbox -Identity $adresse -ErrorAction Stop } catch { $null }
        if (-not $mbx) { throw "Postfach '${adresse}' nicht gefunden." }
        $wert = "$($mbx.$attribut)"
        if (-not $wert) {
            $setzen = @{ Identity = $adresse; $attribut = $markierung }
            Set-Mailbox @setzen
            Write-Host "Markiert: ${adresse}"
        }
        elseif ($wert -eq $markierung) {
            Write-Host "Schon markiert: ${adresse}"
        }
        else {
            throw "${attribut} von '${adresse}' ist schon mit '${wert}' belegt, nichts wurde geändert. Eine freie Nummer von 1 bis 15 wählen und das Skript mit -Feld <Nummer> erneut starten."
        }
    }

    # f) Bereich, Identität, Rollenzuweisung
    $bereich = try { Get-ManagementScope -Identity $scopeName -ErrorAction Stop } catch { $null }
    if (-not $bereich) {
        New-ManagementScope -Name $scopeName -RecipientRestrictionFilter "${attribut} -eq '${markierung}'" | Out-Null
        Write-Host "Bereich angelegt: ${scopeName}"
    }
    elseif ("$($bereich.RecipientFilter)" -notlike "*${attribut} *") {
        throw "Den Bereich '${scopeName}' gibt es schon, er prüft aber ein anderes Feld ($($bereich.RecipientFilter)). Das Skript mit derselben Nummer wie beim ersten Mal starten (-Feld)."
    }
    else { Write-Host "Bereich vorhanden: ${scopeName}" }

    # try nur per Zuweisung als Ausdruck nutzbar, nicht in Klammern
    $sp = try { Get-ServicePrincipal -Identity $principalId -ErrorAction Stop } catch { $null }
    if (-not $sp) {
        New-ServicePrincipal -AppId $appId -ObjectId $principalId -DisplayName "Mailbox Desk $FunctionApp" | Out-Null
        Write-Host 'Identität in Exchange angelegt.'
    }
    else { Write-Host 'Identität in Exchange vorhanden.' }

    $vorhanden = try {
        Get-ManagementRoleAssignment -RoleAssignee $principalId -ErrorAction Stop |
            Where-Object { "$($_.Role)" -eq $rolle -and "$($_.CustomResourceScope)" -eq $scopeName }
    } catch { $null }
    if (-not $vorhanden) {
        try {
            New-ManagementRoleAssignment -Name $zuweisung -App $principalId -Role $rolle -CustomResourceScope $scopeName | Out-Null
            Write-Host "Rolle zugewiesen: ${rolle}"
        }
        catch {
            if ($_.Exception.Message -like '*delegating role assignment*') {
                Show-ExchangeHinweis
                exit 1
            }
            # Zweiter Lauf, wenn die Suche oben die Zuweisung nicht gefunden hat
            if ($_.Exception.Message -like '*already exists*') {
                Write-Host "Rollenzuweisung vorhanden: ${rolle}"
            }
            else { throw }
        }
    }
    else { Write-Host "Rollenzuweisung vorhanden: ${rolle}" }

    # g) Prüfung
    Write-Host ''
    Write-Host 'Prüfung:'
    $alleOk = $true
    foreach ($adresse in $Postfach) {
        $ok = $false
        try {
            $ergebnis = Test-ServicePrincipalAuthorization -Identity $principalId -Resource $adresse
            $ok = [bool]($ergebnis | Where-Object { $_.RoleName -eq $rolle -and $_.InScope })
        }
        catch { Write-Host "  Prüfung für ${adresse} fehlgeschlagen: $($_.Exception.Message)" -ForegroundColor Yellow }
        if ($ok) { Write-Host "  OK        ${adresse}" -ForegroundColor Green }
        else { Write-Host "  NICHT OK  ${adresse}" -ForegroundColor Red; $alleOk = $false }
    }
    Write-Host ''
    Write-Host 'Im Ablauf greifen neue Rechte nach bis zu 3 Stunden. Bis dahin bekommen neue Mails keine Nummer, danach holt der Ablauf sie nach.'
    if (-not $alleOk) {
        Write-Host 'Wurde ein Postfach gerade erst markiert, kann die Prüfung einige Minuten hinterherhängen. Dann das Skript in 10 Minuten erneut ausführen, es ändert nichts doppelt.' -ForegroundColor Yellow
        exit 1
    }
}
catch {
    Write-Host ''
    Write-Host "Fehler: $($_.Exception.Message)" -ForegroundColor Red
    if ($_.Exception.Message -like '*delegating role assignment*') { Show-ExchangeHinweis }
    exit 1
}
